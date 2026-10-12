"""Run mini-swe-agent (https://github.com/SWE-agent/mini-swe-agent) on one experiment 3 task.

    python -I mini_swe_agent.py <config.json>      # the OpenRouter key arrives on stdin

The agent runs as the package ships it: DefaultAgent with the prompts from its own mini.yaml
(the tool-calling configuration behind the `mini` command), the OpenRouter tool-calling model,
and LocalEnvironment. Only the limits, the model name and (optionally) OpenRouter request fields such as provider routing
("model_kwargs") come from the config file:

    {"model": "...", "cwd": "...", "task": "...", "step_limit": 50, "cost_limit": 0.25,
     "wall_time_limit_seconds": 600, "command_timeout": 30, "trajectory": "/path/out.json"}

With "dry_commands": [...] in the config, mini-swe-agent's own DeterministicModel issues those
commands instead of a real model (offline pipeline tests; no key needed).

The key is read from stdin, given to the model object, and removed from os.environ before the
agent runs any command (LocalEnvironment passes os.environ to every command it runs).

Prints one JSON line: exit_status ("Submitted", "LimitsExceeded", "TimeExceeded",
"RepeatedFormatError" or an exception name), cost, api_calls, steps, input/output tokens.
"""

import json
import os
import sys
import traceback
from pathlib import Path

import yaml
import minisweagent
from minisweagent import __version__
from minisweagent.agents.default import DefaultAgent
from minisweagent.environments.local import LocalEnvironment
from minisweagent.models.openrouter_model import OpenRouterModel
from minisweagent.models.test_models import DeterministicModel, make_output

EXPECTED_VERSION = "2.4.6"


def main() -> int:
    cfg = json.loads(Path(sys.argv[1]).read_text())
    key = sys.stdin.read().strip()
    if __version__ != EXPECTED_VERSION:
        print(json.dumps({"exit_status": "HarnessError", "error": f"mini-swe-agent {__version__}, expected {EXPECTED_VERSION}"}))
        return 1

    shipped = yaml.safe_load((Path(minisweagent.__file__).parent / "config" / "mini.yaml").read_text())
    model_cfg = {k: v for k, v in shipped["model"].items() if k in ("observation_template", "format_error_template")}

    if "dry_commands" in cfg:
        outputs = [make_output("dry run", [{"command": c}], cost=0.0) for c in cfg["dry_commands"]]
        model = DeterministicModel(outputs=outputs, cost_per_call=0.0, **model_cfg)
    else:
        os.environ["OPENROUTER_API_KEY"] = key
        model = OpenRouterModel(model_name=cfg["model"], model_kwargs=cfg.get("model_kwargs", {}), **model_cfg)
        del os.environ["OPENROUTER_API_KEY"]
    key = ""

    env = LocalEnvironment(cwd=cfg["cwd"], env=shipped["environment"]["env"], timeout=cfg.get("command_timeout", 30))
    agent = DefaultAgent(
        model,
        env,
        system_template=shipped["agent"]["system_template"],
        instance_template=shipped["agent"]["instance_template"],
        step_limit=cfg["step_limit"],
        cost_limit=cfg["cost_limit"],
        wall_time_limit_seconds=cfg["wall_time_limit_seconds"],
        output_path=Path(cfg["trajectory"]) if cfg.get("trajectory") else None,
    )
    error = None
    try:
        info = agent.run(cfg["task"])
        exit_status = info.get("exit_status", "")
    except Exception as e:  # provider failure after the model's own retries, or a bug
        exit_status = type(e).__name__
        error = "".join(traceback.format_exception_only(e)).strip()[:500]

    input_tokens = output_tokens = 0
    for m in agent.messages:
        usage = (m.get("extra") or {}).get("response", {}).get("usage") or {}
        input_tokens += usage.get("prompt_tokens", 0) or 0
        output_tokens += usage.get("completion_tokens", 0) or 0
    tool_calls = sum(len((m.get("extra") or {}).get("actions") or []) for m in agent.messages if m.get("role") == "assistant")
    print(json.dumps({
        "exit_status": exit_status,
        "error": error,
        "cost": agent.cost,
        "api_calls": agent.n_calls,
        "tool_calls": tool_calls,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "final_text": (agent.messages[-1].get("content") or "")[-400:] if agent.messages else "",
    }))
    return 0


if __name__ == "__main__":
    sys.exit(main())
