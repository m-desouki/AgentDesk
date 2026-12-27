# Runs a command in a real terminal (pty) and types what the test asks for.
# argv: json steps [[wait_for, send], ...], then the command. send "signal:15" sends that signal, "close" closes the terminal:
# the exit status is then the command's, or 99 when it did not end. Nothing it started outlives this program.
import fcntl, json, os, pty, select, signal, struct, sys, termios, time
steps = json.loads(sys.argv[1]); cmd = sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.environ['TERM'] = 'xterm-256color'
    os.execvp(cmd[0], cmd)
# The command has a session of its own: a signal to this program does not reach it.
def stop(*_):
    try: os.killpg(pid, signal.SIGKILL)
    except OSError: pass
    sys.exit(98)
signal.signal(signal.SIGTERM, stop); signal.signal(signal.SIGHUP, stop)
# A narrow panel, as in the desktop app.
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 40, 0, 0))
out = b''; mark = 0; end = time.time() + 50
while time.time() < end:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try: d = os.read(fd, 65536)
        except OSError: d = b''
        if not d: break
        out += d
    if steps:
        i = out.find(steps[0][0].encode(), mark)
        if i >= 0:
            mark = i + len(steps[0][0].encode())
            time.sleep(steps[0][2] if len(steps[0]) > 2 else 0.1)
            t = steps.pop(0)[1]
            if t == 'close':
                os.close(fd)
                limit = time.time() + 10
                while time.time() < limit:
                    done, st = os.waitpid(pid, os.WNOHANG)
                    if done:
                        sys.stdout.buffer.write(out)
                        sys.exit(os.waitstatus_to_exitcode(st) & 255)
                    time.sleep(0.05)
                os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
                sys.exit(99)
            if t.startswith('signal:'): os.kill(pid, int(t[7:]))
            else: os.write(fd, t.encode())
else:
    os.kill(pid, 9)
_, st = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(st) & 255)
