# Read by the shell hooks under Git Bash on Windows, before anything else. They know it by the registry under /proc, which only the systems made
# from Cygwin have: a variable such as $OS could be set by a project, and a guard would be off. The shell there is bash 5, not dash. A started
# program or a subshell costs a tenth of a second and more, so stdin and files are read by the shell itself, with nothing started; and a
# path may be C:\Users\x (from Claude Code), C:\\Users\\x (in JSON) or /c/Users/x ($PWD). With / in place of \ the hooks can take a
# path apart, and Git Bash and node both open it.
#   event, head   stdin, and its first 64 KB
#   root_of       how an absolute path may begin, beside /
#   home          the account's folder as node sees it; $HOME may name another
root_of='[A-Za-z]:/'
slashes() { value=${1//\\//}; }
slashes "${USERPROFILE:-$HOME}"; home=$value
json_path() { value=${1//\\\\//}; value=${value//\\//}; }
start_of() { value=; IFS= LC_ALL=C read -r -N "$1" value < "$2"; }
same_file() { [ "$1" -ef "$2" ]; }

# read ends with 1 at the end of the input, with what it had until then
event=
while IFS= LC_ALL=C read -r -N 65536 part; do event+=$part; done
event+=$part
head=${event:0:65536}
