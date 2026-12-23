# Sourced by the container script in story-shots.sh. Kept apart so
# tests/prune.test.ts can call it without Docker.

# prune_baselines DIR SHOTS INCLUDE EXCLUDE: delete the baselines in DIR that
# the run did not shoot: of a story that is gone or now skipped, or a narrow
# shot no longer asked for. SHOTS lists the
# file names it shot, one per line. INCLUDE and EXCLUDE are the comma-separated
# id prefixes the run took, and a baseline whose story they leave out is kept.
# They are compared with the story id, not the file name: `a--b-` covers
# `a--b-c` and not `a--b`, whose file is `a--b--light.png`.
prune_baselines() {
  local dir="$1" shots="$2" file name id p covered
  # `<id>--<theme>.png` or `<id>--<theme>--narrow.png`.
  local named='^(.+)--(light|dark)(--narrow)?\.png$'
  local includes=() excludes=()
  IFS=, read -ra includes <<< "$3"
  IFS=, read -ra excludes <<< "$4"
  for file in "$dir"/*.png; do
    [[ -e "$file" ]] || continue
    name="$(basename "$file")"
    id="${name%.png}"
    [[ "$name" =~ $named ]] && id="${BASH_REMATCH[1]}"
    covered=0
    [[ -n "$3" ]] || covered=1
    # The expansion bash 3.2 needs for an empty array under `set -u`.
    for p in ${includes[@]+"${includes[@]}"}; do [[ "$id" == "$p"* ]] && covered=1; done
    for p in ${excludes[@]+"${excludes[@]}"}; do [[ "$id" == "$p"* ]] && covered=0; done
    if [[ $covered -eq 1 ]] && ! grep -qxF -- "$name" "$shots"; then rm -f -- "$file"; fi
  done
}
