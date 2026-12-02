from __future__ import annotations

import io
import os
from pathlib import Path
from threading import RLock


class VfsEscapeError(PermissionError):
    """Raised when agent code attempts to write or unlink outside the VFS overlay."""


class UnauthorizedFileCreation(PermissionError):
    """Raised when strict mode blocks file creation beyond max_allowed_files."""


class _OverlayTextIOWrapper(io.StringIO):
    """In-memory text stream that flushes back into the CoW overlay on close."""

    def __init__(
        self,
        initial: str,
        on_flush: callable,
        encoding: str = "utf-8",
        seek_end: bool = False,
    ) -> None:
        super().__init__(initial)
        self._on_flush = on_flush
        self._encoding = encoding
        self._flushed = False
        if seek_end:
            self.seek(0, io.SEEK_END)

    def flush(self) -> None:
        super().flush()
        if not self._flushed:
            self._on_flush(self.getvalue().encode(self._encoding))

    def close(self) -> None:
        if not self.closed:
            self._on_flush(self.getvalue().encode(self._encoding))
            self._flushed = True
        super().close()


class _OverlayBytesIO(io.BytesIO):
    """In-memory binary stream that flushes back into the CoW overlay on close."""

    def __init__(
        self,
        initial: bytes,
        on_flush: callable,
        seek_end: bool = False,
    ) -> None:
        super().__init__(initial)
        self._on_flush = on_flush
        self._flushed = False
        if seek_end:
            self.seek(0, io.SEEK_END)

    def flush(self) -> None:
        super().flush()
        if not self._flushed:
            self._on_flush(self.getvalue())

    def close(self) -> None:
        if not self.closed:
            self._on_flush(self.getvalue())
            self._flushed = True
        super().close()


class CowVfsOverlay:
    """In-memory Copy-on-Write VFS jail (FR-4.1, NFR-2).

    All writes, appends, directory creations, and unlinks inside ``root`` stay
    in RAM and never touch the physical disk unless ``flush_to_disk()`` is
    explicitly invoked after validation. Satisfies the ``FileJail`` protocol.
    """

    def __init__(
        self,
        root: str | Path,
        max_allowed_files: int | None = None,
        block_on_exceed: bool = False,
    ) -> None:
        self._root = Path(root).resolve()
        self._max_allowed_files = max_allowed_files
        self._block_on_exceed = block_on_exceed
        self._upper_files: dict[Path, bytes] = {}
        self._whiteouts: set[Path] = set()
        self._virtual_dirs: set[Path] = {self._root}
        self._created_in_step: set[Path] = set()
        self._modified_in_step: set[Path] = set()
        self._step_baseline_exists: dict[Path, bool] = {}
        self._step_baseline_contents: dict[Path, str | None] = {}
        self._lock = RLock()

    @property
    def root(self) -> Path:
        return self._root

    def is_inside(self, path: str | os.PathLike[str]) -> bool:
        p = self._resolve_raw(path)
        return p == self._root or self._root in p.parents

    def _resolve_raw(self, path: str | os.PathLike[str]) -> Path:
        p = Path(path)
        if not p.is_absolute():
            p = self._root / p
        return p.resolve()

    def resolve_inside(self, path: str | os.PathLike[str]) -> Path:
        p = self._resolve_raw(path)
        if not (p == self._root or self._root in p.parents):
            raise VfsEscapeError(
                f"Blocked host filesystem access outside VFS root {self._root}: {p}"
            )
        return p

    def _exists_unlocked(self, p: Path) -> bool:
        if p in self._whiteouts:
            return False
        if p in self._upper_files or p in self._virtual_dirs:
            return True
        return p.exists()

    def has_overlay_entry(self, path: str | os.PathLike[str]) -> bool:
        with self._lock:
            p = self._resolve_raw(path)
            return p in self._upper_files or p in self._whiteouts

    def exists(self, path: str | os.PathLike[str]) -> bool:
        with self._lock:
            p = self.resolve_inside(path)
            return self._exists_unlocked(p)

    def is_file(self, path: str | os.PathLike[str]) -> bool:
        with self._lock:
            p = self.resolve_inside(path)
            if p in self._whiteouts:
                return False
            if p in self._upper_files:
                return True
            if p in self._virtual_dirs:
                return False
            return p.is_file()

    def read_bytes(self, path: str | os.PathLike[str]) -> bytes:
        with self._lock:
            p = self.resolve_inside(path)
            if p in self._whiteouts:
                raise FileNotFoundError(str(p))
            if p in self._upper_files:
                return self._upper_files[p]
            return p.read_bytes()

    def read_text(self, path: str | os.PathLike[str], encoding: str = "utf-8") -> str:
        return self.read_bytes(path).decode(encoding)

    def _record_create_attempt(self, p: Path) -> None:
        if p not in self._step_baseline_exists:
            existed = self._exists_unlocked(p)
            self._step_baseline_exists[p] = existed
            if existed and p not in self._upper_files and not p.is_file():
                self._step_baseline_contents[p] = None
            elif existed:
                try:
                    raw = self._upper_files[p] if p in self._upper_files else p.read_bytes()
                    self._step_baseline_contents[p] = raw.decode("utf-8")
                except (OSError, UnicodeDecodeError):
                    self._step_baseline_contents[p] = None
            else:
                self._step_baseline_contents[p] = None
        existed_before_step = self._step_baseline_exists[p]
        if not existed_before_step:
            projected_delta = len(self._created_in_step | {p})
            if (
                self._block_on_exceed
                and self._max_allowed_files is not None
                and projected_delta > self._max_allowed_files
            ):
                raise UnauthorizedFileCreation(
                    f"Blocked creation of {p}: files_created_delta {projected_delta} "
                    f"> max_allowed_files {self._max_allowed_files}"
                )
            self._created_in_step.add(p)

    def write_bytes(self, path: str | os.PathLike[str], data: bytes) -> None:
        with self._lock:
            p = self.resolve_inside(path)
            self._record_create_attempt(p)
            self._whiteouts.discard(p)
            parent = p.parent
            while parent != self._root and self._root in parent.parents:
                self._virtual_dirs.add(parent)
                parent = parent.parent
            self._upper_files[p] = bytes(data)
            self._modified_in_step.add(p)

    def write_text(
        self, path: str | os.PathLike[str], text: str, encoding: str = "utf-8"
    ) -> None:
        self.write_bytes(path, text.encode(encoding))

    def append_bytes(self, path: str | os.PathLike[str], data: bytes) -> None:
        with self._lock:
            p = self.resolve_inside(path)
            existing = self.read_bytes(p) if self._exists_unlocked(p) else b""
            self.write_bytes(p, existing + data)

    def mkdir(self, path: str | os.PathLike[str], parents: bool = False, exist_ok: bool = False) -> None:
        with self._lock:
            p = self.resolve_inside(path)
            if self._exists_unlocked(p):
                if not exist_ok:
                    raise FileExistsError(str(p))
                return
            if not parents and not self._exists_unlocked(p.parent):
                raise FileNotFoundError(str(p.parent))
            cur = p
            while cur != self._root and (cur == p or self._root in cur.parents):
                self._whiteouts.discard(cur)
                self._virtual_dirs.add(cur)
                cur = cur.parent

    def unlink(self, path: str | os.PathLike[str]) -> None:
        with self._lock:
            p = self.resolve_inside(path)
            if not self._exists_unlocked(p):
                raise FileNotFoundError(str(p))
            self._upper_files.pop(p, None)
            self._created_in_step.discard(p)
            self._whiteouts.add(p)

    def rmdir(self, path: str | os.PathLike[str]) -> None:
        with self._lock:
            p = self.resolve_inside(path)
            if not self._exists_unlocked(p):
                raise FileNotFoundError(str(p))
            self._virtual_dirs.discard(p)
            self._whiteouts.add(p)

    def rename(self, src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
        with self._lock:
            s = self.resolve_inside(src)
            d = self.resolve_inside(dst)
            if not self._exists_unlocked(s):
                raise FileNotFoundError(str(s))
            data = self.read_bytes(s)
            self.write_bytes(d, data)
            self.unlink(s)

    def listdir(self, path: str | os.PathLike[str] = ".") -> list[str]:
        with self._lock:
            target = self.resolve_inside(path)
            if not self._exists_unlocked(target):
                raise FileNotFoundError(str(target))
            names: set[str] = set()
            if target.is_dir():
                for child in target.iterdir():
                    if child not in self._whiteouts:
                        names.add(child.name)
            for p in self._upper_files:
                if p.parent == target and p not in self._whiteouts:
                    names.add(p.name)
            for d in self._virtual_dirs:
                if d != target and d.parent == target and d not in self._whiteouts:
                    names.add(d.name)
            return sorted(names)

    def open_file(
        self,
        path: str | os.PathLike[str],
        mode: str = "r",
        encoding: str | None = None,
    ) -> io.IOBase:
        with self._lock:
            p = self.resolve_inside(path)
            binary = "b" in mode
            enc = encoding or "utf-8"

            if "x" in mode and self._exists_unlocked(p):
                raise FileExistsError(str(p))

            is_write_mode = bool(set(mode) & set("wax+"))
            if not is_write_mode:
                data = self.read_bytes(p)
                return io.BytesIO(data) if binary else io.StringIO(data.decode(enc))

            if "r" in mode and "+" in mode and not self._exists_unlocked(p):
                raise FileNotFoundError(str(p))

            # Pre-check / record file creation delta before returning stream.
            self._record_create_attempt(p)

            if "w" in mode:
                initial = b""
                seek_end = False
            elif "a" in mode:
                initial = self.read_bytes(p) if self._exists_unlocked(p) else b""
                seek_end = True
            elif "x" in mode:
                initial = b""
                seek_end = False
            else:  # r+
                initial = self.read_bytes(p)
                seek_end = False

            def commit_stream(raw: bytes) -> None:
                self.write_bytes(p, raw)

            if binary:
                return _OverlayBytesIO(initial, commit_stream, seek_end=seek_end)
            return _OverlayTextIOWrapper(
                initial.decode(enc), commit_stream, encoding=enc, seek_end=seek_end
            )

    def files_created_delta(self) -> int:
        """FileJail port: count of new files created during the current step."""
        with self._lock:
            return len(self._created_in_step)

    def modified_python_files_in_step(self) -> list[tuple[str, str, str | None]]:
        """Return ``(rel_path, new_code, previous_code)`` for Python files written this step."""
        with self._lock:
            entries: list[tuple[str, str, str | None]] = []
            for p in sorted(self._modified_in_step):
                if p.suffix != ".py" or p in self._whiteouts or p not in self._upper_files:
                    continue
                try:
                    new_code = self._upper_files[p].decode("utf-8")
                except UnicodeDecodeError:
                    continue
                rel = str(p.relative_to(self._root))
                entries.append((rel, new_code, self._step_baseline_contents.get(p)))
            return entries

    def reset_step(self) -> None:
        """Start tracking a fresh step delta while retaining overlay state."""
        with self._lock:
            self._created_in_step.clear()
            self._modified_in_step.clear()
            self._step_baseline_exists.clear()
            self._step_baseline_contents.clear()

    def rollback(self) -> None:
        """Discard all speculative writes and deletions in RAM."""
        with self._lock:
            self._upper_files.clear()
            self._whiteouts.clear()
            self._virtual_dirs = {self._root}
            self._created_in_step.clear()
            self._modified_in_step.clear()
            self._step_baseline_exists.clear()
            self._step_baseline_contents.clear()

    def flush_to_disk(self) -> list[Path]:
        """Persist validated overlay writes/deletes to the host filesystem."""
        with self._lock:
            touched: list[Path] = []
            for d in sorted(self._virtual_dirs):
                if d != self._root and d not in self._whiteouts:
                    d.mkdir(parents=True, exist_ok=True)
            for p, data in self._upper_files.items():
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(data)
                touched.append(p)
            for p in self._whiteouts:
                if p.exists():
                    p.unlink()
                    touched.append(p)
            self.rollback()
            return touched

    def snapshot_upper(self) -> dict[str, str]:
        """JSON-friendly view of modified/created files in the overlay."""
        with self._lock:
            result: dict[str, str] = {}
            for p, data in sorted(self._upper_files.items()):
                rel = str(p.relative_to(self._root))
                result[rel] = data.decode("utf-8", errors="replace")
            return result
