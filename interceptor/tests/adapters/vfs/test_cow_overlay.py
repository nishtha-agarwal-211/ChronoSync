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


def test_auto_net_loc_delta_and_dead_code_for_vfs_python_writes(tmp_path: Path):
    from interceptor.controllers.step_controller import ExecutionPaused
    from interceptor.models.contract import ChangeContract
    from interceptor.runtime import ChronoSyncSession, InMemoryCommitSink

    existing = tmp_path / "mod.py"
    existing.write_text("def used():\n    return 1\n\nused()\n", encoding="utf-8")

    sink = InMemoryCommitSink()
    with ChronoSyncSession(
        branch_id="main",
        agent_id="coder",
        workspace_root=tmp_path,
        contract=ChangeContract(max_allowed_files=0, max_net_loc=2, max_dead_nodes=0),
        sink=sink,
    ) as session:
        # Modifying an existing file adds only 1 net LOC (3 -> 4), no new files, no dead code.
        with open(existing, "w", encoding="utf-8") as f:
            f.write("def used():\n    return 1\n\nx = used()\nprint(x)\n")
        resp = session.commit_step("edit mod.py", "updated", {"ok": True})
        assert resp.gate_passed is True
        assert sink.steps[0].ast_metrics.net_loc_delta == 1
        assert sink.steps[0].ast_metrics.files_created_delta == 0

        # Adding a dead function in the overlay without passing proposed_code still trips the gate.
        with open(existing, "w", encoding="utf-8") as f:
            f.write("def used():\n    return 1\n\ndef dead_fn():\n    return 2\n\nused()\n")
        with pytest.raises(ExecutionPaused):
            session.commit_step("add dead_fn", "oops", {"ok": False})

    assert sink.steps[1].ast_metrics.gate_passed is False
    assert sink.steps[1].ast_metrics.dead_ast_nodes == 1
