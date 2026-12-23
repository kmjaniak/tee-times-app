#!/usr/bin/env bash
# Publishes a Firestore rules file: bash scripts/publish-rules.sh firestore.rules
# Skips it when the live rules are already the same. Needs gcloud signed in with the "Firebase Rules Admin" role.
set -euo pipefail
TOKEN=$(gcloud auth print-access-token)
api="https://firebaserules.googleapis.com/v1/projects/${PROJECT:?}"
call() { curl -sS --fail-with-body -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" "$@"; }
dir=$(mktemp -d)
live=$(call "$api/releases/cloud.firestore" | jq -r .rulesetName)
if call "https://firebaserules.googleapis.com/v1/$live" | jq -j '.source.files[0].content' | cmp -s - "$1"; then
  echo "These rules are already live."
  exit 0
fi
jq -n --rawfile src "$1" '{source: {files: [{name: "firestore.rules", content: $src}]}}' > "$dir/ruleset.json"
# Creating the ruleset also checks it compiles; a bad file stops here with Firebase's error.
call -o "$dir/created.json" -X POST "$api/rulesets" --data @"$dir/ruleset.json" || { cat "$dir/created.json"; exit 1; }
ruleset=$(jq -r .name "$dir/created.json")
jq -n --arg n "projects/$PROJECT/releases/cloud.firestore" --arg r "$ruleset" '{release: {name: $n, rulesetName: $r}}' > "$dir/release.json"
call -X PATCH "$api/releases/cloud.firestore" --data @"$dir/release.json"
echo "Published $ruleset to Cloud Firestore"
