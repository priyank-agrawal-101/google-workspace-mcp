#!/bin/sh
set -eu

# Railway volumes arrive owned by root. Initialize permissions, then drop privileges.
if [ "$(id -u)" = "0" ]; then
  task_data_dir="${APP_DATA_DIR:-/data}"
  mkdir -p "$task_data_dir"
  chown -R node:node "$task_data_dir"
  chmod 700 "$task_data_dir"
  exec gosu node "$@"
fi
exec "$@"
