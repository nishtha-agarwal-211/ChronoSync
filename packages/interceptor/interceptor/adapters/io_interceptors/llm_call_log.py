from __future__ import annotations

from dataclasses import dataclass
from threading import Lock


class PrefixLLMCallBlocked(RuntimeError):
    """Raised immediately if a cached prefix step (< K) attempts a live LLM call."""


@dataclass(frozen=True)
class RecordedLLMCall:
    tick: int
    model: str
    cached: bool


class TrackedLLMCallLog:
    """Concrete LLMCallLog implementation tracking outbound vs cached LLM calls."""

    def __init__(self, strict_cutoff: bool = True) -> None:
        self._calls: list[RecordedLLMCall] = []
        self._replay_cutoff: int | None = None
        self._strict_cutoff = strict_cutoff
        self._lock = Lock()

    def set_replay_cutoff(self, fork_tick: int | None) -> None:
        """Enforce zero live LLM calls for ticks < fork_tick."""
        with self._lock:
            self._replay_cutoff = fork_tick

    def record_call(self, tick: int, model: str = "", cached: bool = False) -> None:
        with self._lock:
            if (
                not cached
                and self._strict_cutoff
                and self._replay_cutoff is not None
                and tick < self._replay_cutoff
            ):
                self._calls.append(RecordedLLMCall(tick=tick, model=model, cached=False))
                raise PrefixLLMCallBlocked(
                    f"Blocked live LLM call at cached prefix tick {tick} (< {self._replay_cutoff})"
                )
            self._calls.append(RecordedLLMCall(tick=tick, model=model, cached=cached))

    def live_calls_before(self, tick: int) -> int:
        """LLMCallLog port: number of live (non-cached) LLM calls with tick < K."""
        with self._lock:
            return sum(1 for c in self._calls if not c.cached and c.tick < tick)

    def calls(self) -> list[RecordedLLMCall]:
        with self._lock:
            return list(self._calls)

    def reset(self) -> None:
        with self._lock:
            self._calls.clear()
