# Started as `/bin/sh credit-host-start.sh <node> <its options> credit-host.js` by lib/credit-client.js: no files of the host's memory, for good.
ulimit -c 0 || exit 1
exec "$@"
