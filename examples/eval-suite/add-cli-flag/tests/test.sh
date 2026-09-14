#!/bin/bash
set -e
[ "$(node greet.mjs Ada)" = "Hello, Ada!" ]
[ "$(node greet.mjs Ada --shout)" = "HELLO, ADA!" ]
[ "$(node greet.mjs --shout Bo)" = "HELLO, BO!" ]
[ "$(node greet.mjs)" = "Hello, world!" ]
