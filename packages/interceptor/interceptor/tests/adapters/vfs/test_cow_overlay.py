from pathlib import Path
import pytest

from interceptor.adapters.vfs.cow_overlay import (
    CowVfsOverlay,
    UnauthorizedFileCreation,
    VfsEscapeError,
)


def test_writes_and_deletes_stay_in_memory_until_flush(tmp_path: Path):
    existing = tmp_path / "existing.txt"
    existing.write_text("base", encoding="utf-8")

    overlay = CowVfsOverlay(tmp_path)
    overlay.write_text(existing, "modified")
    overlay.write_text(tmp_path / "new.py", "x = 1\n")

    assert existing.read_text(encoding="utf-8") == "base"
    assert not (tmp_path / "new.py").exists()
    assert overlay.read_text(existing) == "modified"
    assert overlay.files_created_delta() == 1

    overlay.unlink(existing)
    assert existing.exists()  # untouched on physical disk
    assert not overlay.exists(existing)

    overlay.flush_to_disk()
    assert not existing.exists()
    assert (tmp_path / "new.py").read_text(encoding="utf-8") == "x = 1\n"


def test_blocks_escape_outside_root(tmp_path: Path):
    overlay = CowVfsOverlay(tmp_path / "sandbox")
    (tmp_path / "sandbox").mkdir()
    with pytest.raises(VfsEscapeError):
        overlay.write_text(tmp_path / "outside.txt", "boom")


def test_strict_mode_blocks_before_exceeding_max_allowed_files(tmp_path: Path):
    overlay = CowVfsOverlay(tmp_path, max_allowed_files=1, block_on_exceed=True)
    overlay.write_text(tmp_path / "ok.py", "a = 1")
    with pytest.raises(UnauthorizedFileCreation):
        overlay.write_text(tmp_path / "extra.py", "b = 2")
    assert not overlay.exists(tmp_path / "extra.py")
    assert overlay.files_created_delta() == 1


def test_rollback_discards_speculative_changes(tmp_path: Path):
    overlay = CowVfsOverlay(tmp_path)
    overlay.write_text(tmp_path / "temp.py", "x = 1")
    assert overlay.files_created_delta() == 1
    overlay.rollback()
    assert overlay.files_created_delta() == 0
    assert not overlay.exists(tmp_path / "temp.py")
