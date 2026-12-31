#!/bin/sh
# Runs a build or typecheck under the factory box's `heavy` lock (FACTORY=1, CI unset).
# Everywhere else, Heroku included, it only runs the command.
heavy="${HOME:-}/projects/factory-infra/pipeline/bin/heavy"
if [ "${FACTORY:-}" = 1 ] && [ -z "${CI:-}" ] && [ -x "$heavy" ]; then
  exec "$heavy" "$@"
fi
exec "$@"
