// What a command exits with; each number has one meaning everywhere (docs/REFERENCE.md, "Exit codes"). No dependencies.
module.exports = {
  OK: 0,
  FAILED: 1, // understood, and could not be done or was refused
  USAGE: 2, // wrong arguments, or no usable config: nothing was tried
  PORT_TAKEN: 3, // another program holds the project's port
  NOT_RUNNING: 4, // `status` only: this project's server does not run
  INTERRUPTED: 5, // `gate` only: the computer slept during the tests and they did not pass; no verdict on the code
};
