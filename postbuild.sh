#!/usr/bin/env sh

exists() {
  if [ ! -f $1 ]; then
    echo "$1 does not exist"
    exit 1
  fi

  if [ ! -s $1 ]; then
    echo "$1 is empty"
    exit 1
  fi
}

exists dist/fetch.d.ts
exists dist/fetch.d.cts
exists dist/fetch.js
exists dist/fetch.cjs

if [ ! $(find "dist" -maxdepth 1 -type f | wc -l) -eq 4 ]; then
  exit 1;
fi;

node_modules/.bin/attw --pack .
