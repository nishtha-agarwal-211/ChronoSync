from __future__ import annotations

from interceptor.models.contract import ChangeContract, GateResult
from interceptor.models.step import ASTMetrics

from .ports import CodeAnalyzer, FileJail


class GuardrailController:
    def __init__(self, contract: ChangeContract, analyzer: CodeAnalyzer, jail: FileJail) -> None:
        self._contract = contract
        self._analyzer = analyzer
        self._jail = jail

    def _analyze_code(self, code: str, previous: str | None) -> ASTMetrics:
        if previous is not None:
            return self._analyzer.analyze(code, previous=previous)  # type: ignore[call-arg]
        return self._analyzer.analyze(code)

    def check(
        self,
        proposed_code: str | None,
        previous_code: str | None = None,
    ) -> tuple[ASTMetrics, GateResult]:
        """Measure the step, compare to the Change Contract, set gate_passed."""
        extra_violations: list[str] = []
        if proposed_code is not None:
            try:
                code_metrics = self._analyze_code(proposed_code, previous_code)
            except Exception as exc:
                if type(exc).__name__ == "CodeParseError":
                    code_metrics = ASTMetrics()
                    extra_violations.append(f"syntax_error: {exc}")
                else:
                    raise
        elif hasattr(self._jail, "modified_python_files_in_step"):
            py_files = self._jail.modified_python_files_in_step()
            net_loc = 0
            dead_nodes = 0
            for rel_path, new_code, prev_code in py_files:
                try:
                    m = self._analyze_code(new_code, prev_code)
                    net_loc += m.net_loc_delta
                    dead_nodes += m.dead_ast_nodes
                except Exception as exc:
                    if type(exc).__name__ == "CodeParseError":
                        extra_violations.append(f"syntax_error ({rel_path}): {exc}")
                    else:
                        raise
            code_metrics = ASTMetrics(net_loc_delta=net_loc, dead_ast_nodes=dead_nodes)
        else:
            code_metrics = ASTMetrics()

        measured = ASTMetrics(
            net_loc_delta=code_metrics.net_loc_delta,
            dead_ast_nodes=code_metrics.dead_ast_nodes,
            files_created_delta=self._jail.files_created_delta(),
            max_allowed_files=self._contract.max_allowed_files,
        )
        result = self._contract.evaluate(measured)
        if extra_violations:
            result = GateResult(
                passed=False,
                violations=[*result.violations, *extra_violations],
            )
        return measured.model_copy(update={"gate_passed": result.passed}), result
