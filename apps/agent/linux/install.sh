#!/usr/bin/env bash
# Raja Emas Edge for Linux — installer for Orange Pi (Armbian / Ubuntu / Debian), mini PC or laptop.
#
#   git clone https://github.com/syuhadahanif13/monitor-cs.git && cd monitor-cs
#   sudo bash apps/agent/linux/install.sh                        # install / update
#   sudo bash apps/agent/linux/install.sh 'rajaemas-edge://setup?server=…&token=…'   # + pair
#
# Installs: Node.js 22 (if missing), ffmpeg, adb; the edge to /opt/rajaemas-edge; a systemd
# service "rajaemas-edge" that starts on boot and restarts on failure; the `rajaemas-edge` command;
# and, on boards with a desktop, the "Raja Emas Edge" app (menu icon + opens full screen at login).
#   RAJAEMAS_EDGE_AUTOSTART=0 sudo -E bash …   → app in the menu only, not opened at login
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Jalankan dengan sudo: sudo bash $0 $*"; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"     # apps/agent
APP=/opt/rajaemas-edge
ETC=/etc/rajaemas-edge
VAR=/var/lib/rajaemas-edge
USER_NAME=rajaemas-edge

echo "==> Paket sistem (ffmpeg, adb)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl ffmpeg adb >/dev/null
apt-get install -y -qq android-sdk-platform-tools-common >/dev/null 2>&1 || true   # udev rules for Android devices

need_node=1
if command -v node >/dev/null; then
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 20 ] && need_node=0
fi
if [ "$need_node" -eq 1 ]; then
  echo "==> Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "    node $(node -v), ffmpeg $(ffmpeg -version | head -1 | awk '{print $3}'), $(adb version | head -1)"

echo "==> Pengguna layanan & folder"
id "$USER_NAME" >/dev/null 2>&1 || useradd --system --home-dir "$VAR" --shell /usr/sbin/nologin "$USER_NAME"
for g in plugdev video dialout; do getent group "$g" >/dev/null && usermod -aG "$g" "$USER_NAME"; done
install -d -o "$USER_NAME" -g "$USER_NAME" -m 0750 "$VAR"
install -d -o "$USER_NAME" -g "$USER_NAME" -m 0700 "$ETC"

echo "==> Aplikasi edge -> $APP"
install -d "$APP"
rm -rf "$APP/src"
cp -r "$SRC/src" "$APP/src"
cp "$SRC/package.json" "$APP/package.json"
# ffmpeg-static (optional) is skipped: the system ffmpeg is used. --ignore-scripts: the SQLCipher
# module ships prebuilt binaries (linux-arm64 / linux-x64), nothing needs compiling on the board.
(cd "$APP" && npm install --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund --loglevel=error)

echo "==> Akses USB ke alat XRF (ADB) tanpa root"
install -d /etc/udev/rules.d
cat > /etc/udev/rules.d/51-rajaemas-edge-adb.rules <<'RULES'
# Raja Emas Edge: the TrueX XRF analyzer is an Android device reached over ADB.
# Dedicated edge box: let the plugdev group open USB devices (ADB needs raw USB access).
SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", MODE="0664", GROUP="plugdev"
# Niton XL2 XRF analyzer is a USB serial device: ModemManager must not probe it with modem commands.
SUBSYSTEM=="usb", ATTR{idVendor}=="04d6", ATTR{idProduct}=="4002", ENV{ID_MM_DEVICE_IGNORE}="1"
SUBSYSTEM=="usb", ATTR{idVendor}=="0ebb", ENV{ID_MM_DEVICE_IGNORE}="1"
RULES
udevadm control --reload-rules && udevadm trigger || true

echo "==> Layanan systemd"
install -d /etc/systemd/system
cat > /etc/systemd/system/rajaemas-edge.service <<UNIT
[Unit]
Description=Raja Emas Edge (kamera counter + alat XRF TrueX)
After=network-online.target
Wants=network-online.target

[Service]
User=$USER_NAME
Group=$USER_NAME
SupplementaryGroups=plugdev video dialout
Environment=HOME=$VAR
Environment=RAJAEMAS_EDGE_CONFIG=$ETC/config.json
Environment=RAJAEMAS_EDGE_STATE=$VAR/state.json
Environment=NODE_ENV=production
WorkingDirectory=$APP
ExecStart=$(command -v node) $APP/src/index.js
Restart=always
RestartSec=1

[Install]
WantedBy=multi-user.target
UNIT

cat > /usr/local/bin/rajaemas-edge <<CLI
#!/usr/bin/env bash
# rajaemas-edge setup '<link>' | status | logs | restart | stop | start | gui [--kiosk]
set -e
case "\${1:-status}" in
  setup)
    [ -n "\${2:-}" ] || { echo "Pakai: sudo rajaemas-edge setup 'rajaemas-edge://setup?server=…&token=…'"; exit 1; }
    sudo -u $USER_NAME RAJAEMAS_EDGE_CONFIG=$ETC/config.json $(command -v node) $APP/src/index.js setup "\$2"
    systemctl restart rajaemas-edge && echo "Layanan dijalankan ulang." ;;
  status)  systemctl --no-pager status rajaemas-edge | head -5; echo; curl -fsS http://127.0.0.1:8090/status 2>/dev/null && echo ;;
  gui)     shift; exec /usr/local/bin/rajaemas-edge-gui "\$@" ;;
  logs)    journalctl -u rajaemas-edge -f -n 100 ;;
  restart|stop|start) systemctl "\$1" rajaemas-edge ;;
  *) echo "rajaemas-edge setup '<link>' | status | logs | restart | stop | start | gui [--kiosk]"; exit 1 ;;
esac
CLI
chmod 0755 /usr/local/bin/rajaemas-edge

echo "==> Aplikasi desktop Raja Emas Edge"
cat > /usr/local/bin/rajaemas-edge-gui <<'GUI'
#!/usr/bin/env bash
# Opens the Raja Emas Edge app window (served by the rajaemas-edge service on localhost:8090).
#   rajaemas-edge-gui            window
#   rajaemas-edge-gui --kiosk    full screen (used at login); close with Alt+F4
URL=http://localhost:8090/
KIOSK=0; [ "${1:-}" = "--kiosk" ] && KIOSK=1
for _ in $(seq 1 60); do curl -fsS -o /dev/null "${URL}status" 2>/dev/null && break; sleep 1; done
PROFILE="${XDG_CONFIG_HOME:-$HOME/.config}/rajaemas-edge-app"
for b in chromium chromium-browser google-chrome-stable google-chrome microsoft-edge; do
  if command -v "$b" >/dev/null 2>&1; then
    args=(--app="$URL" --user-data-dir="$PROFILE" --class=RajaEmasEdge --no-first-run --no-default-browser-check
      --disable-translate --noerrdialogs --disable-session-crashed-bubble --disable-infobars
      --check-for-update-interval=31536000 --password-store=basic --overscroll-history-navigation=0)
    if [ "$KIOSK" = 1 ]; then args+=(--kiosk); else args+=(--window-size=1280,800); fi
    exec "$b" "${args[@]}"
  fi
done
if command -v firefox >/dev/null 2>&1; then
  if [ "$KIOSK" = 1 ]; then exec firefox --kiosk "$URL"; else exec firefox --new-window "$URL"; fi
fi
exec xdg-open "$URL"
GUI
chmod 0755 /usr/local/bin/rajaemas-edge-gui
install -D -m 0644 "$SRC/linux/icon.png" /usr/share/icons/hicolor/512x512/apps/rajaemas-edge.png
install -d /usr/share/applications
cat > /usr/share/applications/rajaemas-edge.desktop <<'DESK'
[Desktop Entry]
Type=Application
Name=Raja Emas Edge
Comment=Kamera counter & alat XRF Raja Emas
Exec=/usr/local/bin/rajaemas-edge-gui
Icon=rajaemas-edge
Terminal=false
Categories=Utility;
StartupWMClass=RajaEmasEdge
DESK
has_desktop=0
ls /usr/share/xsessions/*.desktop /usr/share/wayland-sessions/*.desktop >/dev/null 2>&1 && has_desktop=1
if [ "$has_desktop" = 1 ]; then
  if ! command -v chromium >/dev/null && ! command -v chromium-browser >/dev/null && ! command -v google-chrome-stable >/dev/null && ! command -v firefox >/dev/null; then
    echo "    memasang Chromium untuk jendela aplikasi"
    apt-get install -y -qq chromium >/dev/null 2>&1 || apt-get install -y -qq chromium-browser >/dev/null 2>&1 || echo "    (Chromium tidak bisa dipasang otomatis — pasang browser lalu jalankan: rajaemas-edge gui)"
  fi
  if [ "${RAJAEMAS_EDGE_AUTOSTART:-1}" != 0 ]; then
    install -d /etc/xdg/autostart
    sed -e 's#^Exec=.*#Exec=/usr/local/bin/rajaemas-edge-gui#' \
      /usr/share/applications/rajaemas-edge.desktop > /etc/xdg/autostart/rajaemas-edge.desktop
    echo "    aplikasi terbuka otomatis (jendela biasa) setelah login desktop"
  else
    rm -f /etc/xdg/autostart/rajaemas-edge.desktop
  fi
else
  echo "    tanpa desktop: buka aplikasi dari komputer lain lewat http://<ip>:8090 (status), atau pasang desktop"
fi
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q /usr/share/icons/hicolor 2>/dev/null || true

systemctl daemon-reload
systemctl enable rajaemas-edge >/dev/null

if [ -n "${1:-}" ]; then
  rajaemas-edge setup "$1"
else
  systemctl restart rajaemas-edge
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
cat <<DONE

Selesai. Raja Emas Edge berjalan sebagai layanan (otomatis menyala saat boot).
  Aplikasi       : menu "Raja Emas Edge", atau: rajaemas-edge gui
  Halaman status : http://${IP:-<ip-orange-pi>}:8090 (dari komputer lain)
  Pasang counter : sudo rajaemas-edge setup '<link dari /admin/pengaturan → Pasang tablet edge → Salin perintah Linux>'
  Log            : rajaemas-edge logs
  Config         : $ETC/config.json
DONE
