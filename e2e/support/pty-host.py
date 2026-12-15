import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

columns, rows = int(sys.argv[1]), int(sys.argv[2])
command = sys.argv[3:]

pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, columns, 0, 0))
    os.execvp(command[0], command)

stdin = sys.stdin.fileno()
stdout = sys.stdout.fileno()


class Terminated(BaseException):
    def __init__(self, signum: int) -> None:
        self.signum = signum


def handle_termination(signum: int, _frame: object) -> None:
    raise Terminated(signum)


try:
    signal.signal(signal.SIGTERM, handle_termination)
    signal.signal(signal.SIGINT, handle_termination)
    reading_stdin = True
    while True:
        sources = [master, stdin] if reading_stdin else [master]
        ready, _, _ = select.select(sources, [], [])
        if master in ready:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                break
            if not chunk:
                break
            os.write(stdout, chunk)
        if reading_stdin and stdin in ready:
            chunk = os.read(stdin, 65536)
            if chunk:
                os.write(master, chunk)
            else:
                reading_stdin = False
except Terminated as exc:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    try:
        os.killpg(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    try:
        os.close(master)
    except OSError:
        pass
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass
    sys.exit(128 + exc.signum)

_, status = os.waitpid(pid, 0)
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
