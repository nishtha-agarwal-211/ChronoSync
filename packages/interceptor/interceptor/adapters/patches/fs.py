from __future__ import annotations

import builtins
import io
import os
from typing import Callable

from interceptor.adapters.vfs.cow_overlay import CowVfsOverlay, VfsEscapeError


def _is_write_mode(mode: str) -> bool:
    return bool(set(mode) & set("wax+"))


def install_fs_write_guard(
    overlay: CowVfsOverlay,
    block_outside: bool = True,
) -> Callable[[], None]:
    """Route writes inside ``overlay.root`` into RAM and block host writes outside (NFR-2).

    Patches ``builtins.open``, ``io.open``, ``os.unlink``, ``os.remove``,
    ``os.rename``, ``os.replace``, ``os.mkdir``, ``os.makedirs``, and ``os.rmdir``.
    """
    orig_builtin_open = builtins.open
    orig_io_open = io.open
    orig_unlink = os.unlink
    orig_remove = os.remove
    orig_rename = os.rename
    orig_replace = os.replace
    orig_mkdir = os.mkdir
    orig_makedirs = os.makedirs
    orig_rmdir = os.rmdir

    def guarded_open(
        file,
        mode="r",
        buffering=-1,
        encoding=None,
        errors=None,
        newline=None,
        closefd=True,
        opener=None,
    ):
        if isinstance(file, (str, os.PathLike)):
            inside = overlay.is_inside(file)
            if _is_write_mode(mode):
                if inside:
                    return overlay.open_file(file, mode=mode, encoding=encoding)
                if block_outside:
                    raise VfsEscapeError(
                        f"Blocked raw open({file!r}, {mode!r}) outside VFS overlay {overlay.root}"
                    )
            elif inside and overlay.has_overlay_entry(file):
                return overlay.open_file(file, mode=mode, encoding=encoding)

        return orig_builtin_open(
            file,
            mode,
            buffering,
            encoding,
            errors,
            newline,
            closefd,
            opener,
        )

    def guarded_unlink(path, *, dir_fd=None):
        if dir_fd is None and isinstance(path, (str, os.PathLike)):
            if overlay.is_inside(path):
                overlay.unlink(path)
                return
            if block_outside:
                raise VfsEscapeError(
                    f"Blocked raw os.unlink({path!r}) outside VFS overlay {overlay.root}"
                )
        elif block_outside:
            raise VfsEscapeError("Blocked raw os.unlink with dir_fd outside VFS overlay")
        orig_unlink(path, dir_fd=dir_fd)

    def _make_rename_guard(orig_fn):
        def guarded_move(src, dst, *, src_dir_fd=None, dst_dir_fd=None):
            if (
                src_dir_fd is None
                and dst_dir_fd is None
                and isinstance(src, (str, os.PathLike))
                and isinstance(dst, (str, os.PathLike))
                and overlay.is_inside(src)
                and overlay.is_inside(dst)
            ):
                overlay.rename(src, dst)
                return
            if block_outside:
                raise VfsEscapeError(
                    f"Blocked raw rename/replace ({src!r} -> {dst!r}) outside VFS overlay"
                )
            orig_fn(src, dst, src_dir_fd=src_dir_fd, dst_dir_fd=dst_dir_fd)

        return guarded_move

    guarded_rename = _make_rename_guard(orig_rename)
    guarded_replace = _make_rename_guard(orig_replace)

    def guarded_mkdir(path, mode=0o777, *, dir_fd=None):
        if dir_fd is None and isinstance(path, (str, os.PathLike)) and overlay.is_inside(path):
            overlay.mkdir(path, parents=False, exist_ok=False)
            return
        if block_outside:
            raise VfsEscapeError(f"Blocked raw os.mkdir({path!r}) outside VFS overlay")
        orig_mkdir(path, mode, dir_fd=dir_fd)

    def guarded_makedirs(name, mode=0o777, exist_ok=False):
        if isinstance(name, (str, os.PathLike)) and overlay.is_inside(name):
            overlay.mkdir(name, parents=True, exist_ok=exist_ok)
            return
        if block_outside:
            raise VfsEscapeError(f"Blocked raw os.makedirs({name!r}) outside VFS overlay")
        orig_makedirs(name, mode, exist_ok=exist_ok)

    def guarded_rmdir(path, *, dir_fd=None):
        if dir_fd is None and isinstance(path, (str, os.PathLike)) and overlay.is_inside(path):
            overlay.rmdir(path)
            return
        if block_outside:
            raise VfsEscapeError(f"Blocked raw os.rmdir({path!r}) outside VFS overlay")
        orig_rmdir(path, dir_fd=dir_fd)

    builtins.open = guarded_open  # type: ignore[assignment]
    io.open = guarded_open  # type: ignore[assignment]
    os.unlink = guarded_unlink  # type: ignore[assignment]
    os.remove = guarded_unlink  # type: ignore[assignment]
    os.rename = guarded_rename  # type: ignore[assignment]
    os.replace = guarded_replace  # type: ignore[assignment]
    os.mkdir = guarded_mkdir  # type: ignore[assignment]
    os.makedirs = guarded_makedirs  # type: ignore[assignment]
    os.rmdir = guarded_rmdir  # type: ignore[assignment]

    def uninstall() -> None:
        builtins.open = orig_builtin_open
        io.open = orig_io_open
        os.unlink = orig_unlink
        os.remove = orig_remove
        os.rename = orig_rename
        os.replace = orig_replace
        os.mkdir = orig_mkdir
        os.makedirs = orig_makedirs
        os.rmdir = orig_rmdir

    return uninstall
