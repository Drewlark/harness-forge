for f in src/*.mjs; do sed -i.bak 's/fetchUserData/loadUser/g' "$f" && rm "$f.bak"; done
