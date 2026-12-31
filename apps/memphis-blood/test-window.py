"""Exercise the Blood window in Xvfb with synthetic model replies, no engine or network."""
import json
import os
from pathlib import Path
import select
import subprocess as sp
import time

APP = Path(__file__).parent / "target/memphis-blood"


def drive(child):
    def command(*args):
        return sp.check_output(["xdotool", *args], text=True, timeout=15).strip()

    def expect(action):
        assert select.select([child.stdout], [], [], 5)[0], action
        request = json.loads(child.stdout.readline())
        assert request["action"] == action, action
        return request

    def send(kind, text="", items=()):
        line = json.dumps(dict(kind=kind, text=text, items=items))
        child.stdin.write((line + "\n").encode())
        child.stdin.flush()

    def key(name):
        command("key", "--clearmodifiers", name)
        time.sleep(0.25)

    window = command("search", "--sync", "--onlyvisible", "--pid", str(child.pid),
                     "--name", "^Memphis .*Blood$").splitlines()[0]
    command("windowfocus", "--sync", window)
    expect("init")
    send("models", "test", ["Test", "Test 2"])
    expect("sessions")
    send("sessions", items=["desktop-" + "x" * 140])
    expect("levels")
    send("levels", "high", ["low", "medium", "high"])
    time.sleep(0.5)
    command("type", "--delay", "18", "fixture")
    key("Return")
    turn = expect("chat")
    assert turn == dict(action="chat", text="fixture", index=0, effort="high")
    send("activity", "Model analizuje", ["thinking"])
    send("activity", "1  ·  memphis_recall", ["start"])
    send("activity", "1  ·  Wykonano  ·  25 ms", ["end"])
    command("mousemove", "--window", window, "1065", "695", "click", "1")
    expect("cancel")
    send("error", "Zatrzymano", ["chat"])
    time.sleep(0.3)
    key("ctrl+m")
    command("type", "--delay", "20", "sample")
    key("Return")
    assert expect("search")["text"] == "sample"
    send("search", items=["<b>plain text</b>"])
    key("alt+c")
    key("ctrl+n")
    expect("new")
    send("new")
    command("windowsize", window, "740", "560")
    time.sleep(0.4)
    size = command("getwindowgeometry", "--shell", window)
    assert "WIDTH=740" in size and "HEIGHT=560" in size, size
    child.stdin.close()
    assert child.wait(timeout=5) == 0
    print("OK — Blood events, effort, cancel, memory, compact window, EOF")


if __name__ == "__main__":
    if os.environ.get("MEMPHIS_DESKTOP_XVFB_TEST") != "1":
        raise RuntimeError("Run in an isolated Xvfb session")
    with sp.Popen([APP], stdin=sp.PIPE, stdout=sp.PIPE, bufsize=0) as child:
        try:
            drive(child)
        finally:
            if child.poll() is None:
                child.terminate()
