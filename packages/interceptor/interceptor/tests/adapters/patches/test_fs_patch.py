import os
from pathlib import Path
import pytest

from interceptor.adapters.patches.fs import install_fs_write_guard
from interceptor.adapters.vfs.cow_overlay import CowVfsOverlay, VfsEscapeError


def test_open_write_and_pathlib_stay_in_overlay_and_reads_see_them(tmp_path: Path):
    overlay = CowVfsOverlay(tmp_path)
    uninstall = install_fs_write_guard(overlay)
    try:
        target = tmp_path / "agent_created.py"
        with open(target, "w", encoding="utf-8") as f:
            f.write("print('hello')\n")

        assert not target.exists()  # host disk untouched
        assert overlay.files_created_delta() == 1
        with open(target, "r", encoding="utf-8") as f:
            assert f.read() == "print('hello')\n"

        Path(tmp_path / "via_pathlib.txt").write_text("ok", encoding="utf-8")
        assert not (tmp_path / "via_pathlib.txt").exists()
        assert overlay.files_created_delta() == 2
    finally:
        uninstall()


def test_os_unlink_inside_overlay_does_not_delete_host_file(tmp_path: Path):
    host_file = tmp_path / "keep_me.txt"
    host_file.write_text("important", encoding="utf-8")

    overlay = CowVfsOverlay(tmp_path)
    uninstall = install_fs_write_guard(overlay)
    try:
        os.unlink(host_file)
        assert not overlay.exists(host_file)
    finally:
        uninstall()

    assert host_file.exists()
    assert host_file.read_text(encoding="utf-8") == "important"


def test_blocks_raw_write_and_unlink_outside_overlay(tmp_path: Path):
    sandbox = tmp_path / "sandbox"
    sandbox.mkdir()
    outside = tmp_path / "outside.txt"
    outside.write_text("safe", encoding="utf-8")

    overlay = CowVfsOverlay(sandbox)
    uninstall = install_fs_write_guard(overlay, block_outside=True)
    try:
        with pytest.raises(VfsEscapeError):
            open(outside, "w", encoding="utf-8")
        with pytest.raises(VfsEscapeError):
            os.unlink(outside)
    finally:
        uninstall()

    assert outside.read_text(encoding="utf-8") == "safe"
