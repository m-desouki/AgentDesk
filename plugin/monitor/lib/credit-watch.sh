#!/bin/sh
# Beside one paid run (lib/credit-run.js): ends it when the monitor is gone, however it went, and when its time is up. A shell and not
# node, so that whoever ends every node process of the machine does not end this one too. It never sees the key.
#   argument: the seconds the run may last. stdin, from the monitor: the run's process group, and "done" when the run ended by itself.
#   A monitor that dies closes stdin.
echo ready
read -r group || exit 0
case "$group" in ''|*[!0-9]*|0|1) exit 0 ;; esac
# $$ is the watcher also in here. Without it nobody knows whose number that is by now: the timer then ends nothing.
( sleep "$1"; kill -0 $$ && kill -s KILL -- "-$group" ) </dev/null >/dev/null 2>&1 &
echo watching
word=''
read -r word
[ "$word" = done ] || kill -s KILL -- "-$group" 2>/dev/null
kill -s KILL 0
