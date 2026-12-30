"""Disposable public-runner qualification. Logs contain counters, not checkpoint bodies."""

import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import tempfile
import time


def emit(key, value):
    print(key, json.dumps(value, separators=(",", ":")), flush=True)


def bytes_available():
    fields = dict(re.findall(r"^(\w+):\s+(\d+) kB", Path("/proc/meminfo").read_text(), re.M))
    return {key: int(fields[key]) * 1024 for key in ("MemTotal", "MemAvailable")}


def sample_disk(root):
    allocated = 0
    seen = set()
    for parent, dirs, files in os.walk(root):
        for name in dirs + files:
            try:
                info = os.lstat(Path(parent, name))
            except FileNotFoundError:
                continue
            inode = info.st_dev, info.st_ino
            if inode not in seen:
                seen.add(inode)
                allocated += info.st_blocks * 512
    return allocated


def run_case(out, label, config):
    log = out / f"{label}.log"
    env = {key: os.environ[key] for key in ("PATH", "HOME")}
    env.update(TMPDIR=str(out), STRESS_CONFIG=json.dumps(config))
    start = time.monotonic()
    peak_rss = peak_disk = 0
    min_free = shutil.disk_usage(out).free
    min_available = bytes_available()["MemAvailable"]
    overlay = phase = None
    with log.open("w") as fp:
        proc = subprocess.Popen(
            ["node", "--test", str(Path(__file__).with_name("weekly.test.mjs"))],
            stdout=fp, stderr=fp, env=env,
        )
        while proc.poll() is None:
            rows = re.findall(r"^STRESS_PHASE (\{[^\n]+\})", log.read_text(), re.M)
            if rows:
                phase = json.loads(rows[-1])
                root = Path(phase["root"])
                try:
                    proc_status = Path(f"/proc/{phase['pid']}/status").read_text()
                    rss = re.search(r"^VmRSS:\s+(\d+)", proc_status, re.M)
                    if rss:
                        peak_rss = max(peak_rss, int(rss[1]) * 1024)
                except FileNotFoundError:
                    pass
                peak_disk = max(peak_disk, sample_disk(root))
                if overlay is None:
                    for master in root.glob("failed-replay-write-*/overlay/data/master.json"):
                        try:
                            source = (root / "collector-state/data/master.json").stat()
                            copy = master.stat()
                            stats = [p.stat() for p in master.parents[1].rglob("*")]
                        except FileNotFoundError:
                            continue
                        overlay = {
                            "hardLinkedMaster": (source.st_dev, source.st_ino) == (copy.st_dev, copy.st_ino),
                            "newPlainBytes": sum(s.st_size for s in stats if stat.S_ISREG(s.st_mode) and s.st_nlink == 1),
                        }
            min_available = min(min_available, bytes_available()["MemAvailable"])
            min_free = min(min_free, shutil.disk_usage(out).free)
            time.sleep(0.1)

    detail = log.read_text()
    code = proc.returncode
    failure = None
    if code:
        failure = "node-heap-exhausted" if "JavaScript heap out of memory" in detail else "phase-failed"
    emit("runner_case", {
        "case": label, "exit": code, "failure": failure,
        "heap_limit_bytes": phase and phase["heapLimit"], "peak_node_rss_bytes": peak_rss,
        "min_host_available_bytes": min_available, "min_disk_free_bytes": min_free,
        "peak_stage_allocated_bytes": peak_disk, "overlay": overlay,
        "process_seconds": round(time.monotonic() - start, 3),
    })
    for line in detail.splitlines():
        if line.startswith("STRESS_SEED ") and label == "seed":
            emit("master_seed", {"bytes": json.loads(line.split(" ", 1)[1])["masterBytes"]})
        if line.startswith("STRESS_RESULT "):
            result = json.loads(line.split(" ", 1)[1])
            if "master" in result:
                result["master_bytes"] = result.pop("master")["size"]
            emit("checkpoint_case", result)
        if line.startswith("STRESS_CONTROL "):
            emit("replay_controls", json.loads(line.split(" ", 1)[1]))
    if code and failure == "phase-failed":
        # Fixtures and paths are synthetic; only a few stack/message lines, never diffs.
        matches = re.findall(r"^(?:  (?:Error|AssertionError|TypeError|SyntaxError):.{0,220}|\s+at file:///[^\n]+)$", detail, re.M)
        for line in matches[:6]:
            print(line, flush=True)
    return not code


def run(out, smoke):
    prefix = secrets.token_hex(4) + "-0000-4000-8000-"
    limit = Path("/sys/fs/cgroup/memory.max")
    emit("runner", {
        **bytes_available(), "cpu_count": len(os.sched_getaffinity(0)),
        "disk_free_bytes": shutil.disk_usage(out).free,
        "cgroup_root_memory_max": limit.read_text().strip() if limit.exists() else None,
        "node": subprocess.check_output(["node", "--version"], text=True).strip(),
        "sha": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(),
    })
    states = out / "states"
    states.mkdir()
    seed = str(states / "seed.bin")
    if not run_case(out, "seed", {"seed": True, "state": seed, **({"masterBytes": 3_000_000} if smoke else {})}):
        return False
    succeeded = set()
    for seq in (1, 2):
        for label in ("stock", "replay"):
            case = f"{label}-{seq}"
            source = "seed" if seq == 1 else f"{label}-1"
            if seq == 2 and source not in succeeded:
                emit("skipped", {"case": case, "missing_prior": source})
                continue
            config = {
                "prefix": prefix, "mode": label, "sequence": seq,
                "state": str(states / f"{source}.bin"), "nextState": str(states / f"{case}.bin"),
                "receipt": str(out / f"{case}.json"),
            }
            if seq == 2 and label == "replay":
                config["priorReceipt"] = str(out / "replay-1.json")
            if run_case(out, case, config):
                succeeded.add(case)

    for seq in (1, 2):
        if not {f"stock-{seq}", f"replay-{seq}"} <= succeeded:
            continue
        stock, replay = (json.loads((out / f"{label}-{seq}.json").read_text()) for label in ("stock", "replay"))
        ordinary, enhanced = dict(stock["files"]), dict(replay["files"])
        assert {key: enhanced.get(key) for key in ordinary} == ordinary
        assert all(stock[key] == replay[key] for key in ("report", "snapshot", "publicFacts", "gc", "fence", "deletes"))
        assert replay["fence"] == [False, True, False]
        emit("parity", {"sequence": seq, "ordinary_equal": True, "extra_written_bytes": replay["written"]-stock["written"], "cold": replay["coldStats"]})

    verify = False
    if "replay-2" in succeeded:
        verify = run_case(out, "verify", {
            "prefix": prefix, "mode": "verify", "sequence": 2,
            "state": str(states / "replay-2.bin"), "priorReceipt": str(out / "replay-2.json"),
        })
    stale = run_case(out, "stale-writer", {"prefix": prefix, "mode": "stale", "sequence": 1, "state": seed})
    return len(succeeded) == 4 and verify and stale


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--smoke", action="store_true", help="local wiring check with a smaller master")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="ble-658-", dir=args.scratch) as root:
        raise SystemExit(0 if run(Path(root), args.smoke) else 1)
