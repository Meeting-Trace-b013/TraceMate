# Runs only inside the isolated restore container.
set -eu

sql() {
  psql -X -v ON_ERROR_STOP=1 -U postgres -d restored -Atc "$1"
}

marker=$(sql "select namespace || ' ' || volume_id from public.audio_storage_identity where singleton = 1")
test -n "$marker"
test -f /audio/.tracemate-audio-volume
test "$(cat /audio/.tracemate-audio-volume)" = "$marker"
namespace=${marker%% *}
test "$(stat -c '%a:%u' /audio)" = '700:1000'
test "$(stat -c '%a:%u' /audio/.tracemate-audio-volume)" = '600:1000'
test "$(stat -c '%a:%u' "/audio/$namespace")" = '700:1000'

# Include files linked to withdrawn consent. The drill has no network or API.
sql "select storage_key, byte_length, sha256 from public.audio_chunks" > /tmp/receipts
checked=0
while IFS='|' read -r key length digest; do
  path="/audio/$namespace/$key.flac"
  test ! -L "$path"
  test -f "$path"
  test "$(stat -c '%a:%u:%s' "$path")" = "600:1000:$length"
  printf '%s  %s\n' "$digest" "$path" | sha256sum -c - >/dev/null
  checked=$((checked + 1))
done < /tmp/receipts

accounts=$(sql 'select count(*) from public.users')
printf 'Restore verified: %s account(s) and %s audio receipt(s) with matching files.\n' "$accounts" "$checked"
