#!/bin/bash
# Raja Emas Edge — remote update (OTA), runs as root (rajaemas-edge-ota.service).
#
# The edge service (user rajaemas-edge, no root) gets {version, url, sha256} from the server over its own
# authenticated socket, checks that the counter is idle, and writes /var/lib/rajaemas-edge/ota/request.json.
# rajaemas-edge-ota.path starts this script, which:
#   1. takes the request away from the edge user (into $DIR, root only) so it cannot be changed afterwards;
#   2. accepts only a package of this program, newer than the installed one, from the allowed address
#      (OTA_URL_PREFIX, the GitHub releases of the edge), whose SHA-256 is the one the server sent;
#   3. keeps the installed version as a package (rollback);
#   4. installs, then waits until the new version runs and is connected to the server (/status on 127.0.0.1);
#   5. otherwise puts the old version back and waits for it the same way.
# The outcome goes to /var/lib/rajaemas-edge/ota/result.json; the edge sends it to the server once connected.
# Interrupted (power cut): at boot the unit runs again on job.json and finishes or rolls back.
set -uo pipefail

PKG=raja-emas-edge
DIR=/var/lib/rajaemas-edge-ota            # root only: job, downloaded and backup packages
EDGE_DIR=/var/lib/rajaemas-edge/ota       # shared with the edge service: request and result
REQ=$EDGE_DIR/request.json
JOB=$DIR/job.json
NODE=/opt/rajaemas-edge/bin/node
OTA_URL_PREFIX="https://github.com/syuhadahanif13/monitor-cs/releases/download/"
HEALTH_SECONDS=150
# A staging mirror: OTA_URL_PREFIX=… in /etc/rajaemas-edge-ota.conf (root only; not the edge's /etc/rajaemas-edge)
[ -r /etc/rajaemas-edge-ota.conf ] && [ "$(stat -c %u /etc/rajaemas-edge-ota.conf)" = 0 ] && . /etc/rajaemas-edge-ota.conf
STATUS_URL="http://127.0.0.1:${STATUS_PORT:-8090}/status"

install -d -m 0700 -o root -g root "$DIR"
log() { echo "[ota] $*"; }

# result.json for the edge: status from to reason
hasil() {
  local tmp
  tmp=$(mktemp "$EDGE_DIR/.result.XXXXXX") || return
  # values go in as arguments, never into the code
  "$NODE" -e 'const [s,f,t,r]=process.argv.slice(1);process.stdout.write(JSON.stringify({status:s,from:f||null,to:t||null,reason:r||null,at:new Date().toISOString()}))' \
    "$1" "${2:-}" "${3:-}" "${4:-}" >"$tmp" 2>/dev/null || { rm -f "$tmp"; return; }
  chown rajaemas-edge:rajaemas-edge "$tmp" 2>/dev/null; chmod 0640 "$tmp"
  mv -f "$tmp" "$EDGE_DIR/result.json"
  log "hasil: $1 ${2:-?} -> ${3:-?} ${4:-}"
}
installed() { dpkg-query -W -f='${Version}' "$PKG" 2>/dev/null || true; }
field() { "$NODE" -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const v=j[process.argv[2]];process.stdout.write(v==null?"":String(v))' "$JOB" "$1" 2>/dev/null; }
setfield() { "$NODE" -e 'const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));j[process.argv[2]]=process.argv[3];fs.writeFileSync(p+".tmp",JSON.stringify(j));fs.renameSync(p+".tmp",p)' "$JOB" "$1" "$2"; }

# The version $1 runs and is connected to the server, twice in a row, within HEALTH_SECONDS.
sehat() {
  local want=$1 end=$((SECONDS + HEALTH_SECONDS)) ok=0 st
  while [ $SECONDS -lt $end ]; do
    st=$(curl -fsS --max-time 3 "$STATUS_URL" 2>/dev/null || true)
    if [ -n "$st" ] && printf '%s' "$st" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.exit(j.connected===true&&j.version===process.argv[1]?0:1)})' "$want" 2>/dev/null; then
      ok=$((ok + 1)); [ $ok -ge 2 ] && return 0
    else
      ok=0
    fi
    sleep 5
  done
  return 1
}

# Builds a package of the installed version (its files, control and maintainer scripts), like dpkg-repack.
repack() {
  local out=$1 v t
  v=$(installed); [ -n "$v" ] || return 1
  t=$(mktemp -d "$DIR/repack.XXXXXX")
  chmod 0755 "$t" # the package's ./ (mktemp makes it 0700)
  mkdir -p "$t/DEBIAN"
  dpkg-query -s "$PKG" | grep -v -E '^(Status|Conffiles):' | sed '/^ \//d' >"$t/DEBIAN/control"
  for s in preinst postinst prerm postrm conffiles; do
    [ -f "/var/lib/dpkg/info/$PKG.$s" ] && cp -p "/var/lib/dpkg/info/$PKG.$s" "$t/DEBIAN/$s"
  done
  # A directory, also one reached through a symlink (/lib -> usr/lib on merged-/usr), is a real directory in the
  # package, as in the original; copying the symlink would leave the files under it out.
  dpkg-query -L "$PKG" | while IFS= read -r f; do
    [ -e "$f" ] || continue
    if [ -d "$f" ]; then mkdir -p "$t$f"; else mkdir -p "$t$(dirname "$f")"; cp -a "$f" "$t$f"; fi
  done
  dpkg-deb -Zgzip -z1 --root-owner-group --build "$t" "$out" >/dev/null 2>&1
  local rc=$?
  rm -rf "$t"
  return $rc
}

# apt resolves a dependency a new version adds (dpkg -i would leave the package half configured); also downgrades (rollback)
pasang() {
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends --allow-downgrades \
    -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef "$1" </dev/null
}

kembalikan() { # $1 from $2 to $3 reason
  local dari=$1 ke=$2 alasan=$3
  if [ ! -s "$DIR/backup.deb" ]; then
    hasil gagal "$dari" "$ke" "$alasan; versi lama tidak bisa dikembalikan (cadangan tidak ada)"
    return
  fi
  log "rollback ke $dari: $alasan"
  setfield phase rollback
  dpkg --configure -a >/dev/null 2>&1 || true
  if pasang "$DIR/backup.deb" && sehat "$dari"; then
    hasil rollback "$dari" "$ke" "$alasan"
  else
    hasil gagal "$dari" "$ke" "$alasan; rollback ke $dari juga tidak tersambung — cek perangkat"
  fi
}

selesai() { rm -f "$JOB" "$DIR/new.deb"; }

# ---------- 1. the job ----------
if [ -s "$REQ" ]; then
  if [ -s "$JOB" ]; then
    log "permintaan baru diabaikan: update lain belum selesai"
    rm -f "$REQ"
  else
    mv -f "$REQ" "$JOB.tmp" && chown root:root "$JOB.tmp" && chmod 0600 "$JOB.tmp" && mv -f "$JOB.tmp" "$JOB"
  fi
fi
[ -s "$JOB" ] || exit 0

TARGET=$(field version); URL=$(field url); SHA=$(field sha256 | tr 'A-F' 'a-f'); PHASE=$(field phase)
FROM=$(field from_installed); [ -n "$FROM" ] || FROM=$(installed)

# ---------- resume after a power cut ----------
if [ -n "$PHASE" ]; then
  log "melanjutkan update $FROM -> $TARGET yang terputus (tahap $PHASE)"
  dpkg --configure -a >/dev/null 2>&1 || true
  if [ "$PHASE" = install ] && [ "$(installed)" = "$TARGET" ] && sehat "$TARGET"; then
    hasil sukses "$FROM" "$TARGET" "selesai setelah perangkat menyala lagi"
    cp -f "$DIR/new.deb" "$DIR/backup.deb" 2>/dev/null || true
  elif [ "$PHASE" = rollback ] && [ "$(installed)" = "$FROM" ] && sehat "$FROM"; then
    hasil rollback "$FROM" "$TARGET" "update terputus (listrik mati?); versi lama jalan lagi"
  else
    kembalikan "$FROM" "$TARGET" "update terputus di tengah jalan (listrik mati?)"
  fi
  selesai; exit 0
fi

# ---------- 2. checks ----------
tolak() { hasil ditolak "$FROM" "$TARGET" "$1"; selesai; exit 0; }
[[ "$TARGET" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || tolak "versi tidak sah"
[[ "$SHA" =~ ^[0-9a-f]{64}$ ]] || tolak "checksum tidak sah"
case "$URL" in "$OTA_URL_PREFIX"*) ;; *) tolak "alamat paket tidak diizinkan: $URL" ;; esac
[[ "$URL" =~ ^https?://[A-Za-z0-9./_:%+-]+\.deb$ ]] || tolak "alamat paket tidak sah"
if [ -n "$FROM" ] && ! dpkg --compare-versions "$TARGET" gt "$FROM"; then tolak "$TARGET tidak lebih baru dari $FROM"; fi
setfield from_installed "$FROM"

rm -f "$DIR/new.deb"
if ! curl -fsSL --proto '=https,http' --max-time 900 --retry 3 -o "$DIR/new.deb" "$URL"; then
  hasil gagal "$FROM" "$TARGET" "unduhan gagal: $URL"; selesai; exit 0
fi
GOT=$(sha256sum "$DIR/new.deb" | cut -d' ' -f1)
[ "$GOT" = "$SHA" ] || tolak "checksum paket tidak cocok (paket rusak atau bukan dari server)"
[ "$(dpkg-deb -f "$DIR/new.deb" Package 2>/dev/null)" = "$PKG" ] || tolak "paket bukan $PKG"
[ "$(dpkg-deb -f "$DIR/new.deb" Version 2>/dev/null)" = "$TARGET" ] || tolak "versi di dalam paket bukan $TARGET"

# ---------- 3. backup of the running version ----------
if [ -n "$FROM" ]; then
  if [ "$(dpkg-deb -f "$DIR/backup.deb" Version 2>/dev/null)" != "$FROM" ]; then
    log "membuat cadangan versi $FROM"
    repack "$DIR/backup.deb.tmp" && mv -f "$DIR/backup.deb.tmp" "$DIR/backup.deb" || { rm -f "$DIR/backup.deb.tmp"; tolak "cadangan versi $FROM tidak bisa dibuat"; }
  fi
fi

# ---------- 4. install and check ----------
log "memasang $TARGET (dari $FROM)"
setfield phase install
if ! pasang "$DIR/new.deb"; then
  kembalikan "$FROM" "$TARGET" "dpkg gagal memasang $TARGET"
elif ! sehat "$TARGET"; then
  kembalikan "$FROM" "$TARGET" "$TARGET tidak jalan atau tidak tersambung ke server dalam $HEALTH_SECONDS detik"
else
  hasil sukses "$FROM" "$TARGET" ""
  mv -f "$DIR/new.deb" "$DIR/backup.deb" # the rollback of the next update
fi
selesai
exit 0
