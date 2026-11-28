#!/usr/bin/env bash
# Meldet die Hardware dieses Linux-/macOS-Rechners an das IT-Inventar.
# Aufruf:  ./inventar-agent.sh https://inventar.firma.local inv_xxx [--dry-run]
# Für Seriennummer/Hersteller unter Linux sind Root-Rechte nötig (dmidecode bzw. /sys/class/dmi).
set -euo pipefail

SERVER="${1:?Server-URL fehlt}"
TOKEN="${2:?API-Token fehlt}"
DRY="${3:-}"

json_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n\r'; }
read_file() { [ -r "$1" ] && tr -d '\n' < "$1" || true; }

OS_NAME="$(uname -s)"
HOSTNAME_S="$(hostname -s 2>/dev/null || hostname)"
ENCRYPTED=false
CHASSIS=desktop

if [ "$OS_NAME" = "Darwin" ]; then
  SERIAL="$(ioreg -l | awk -F'"' '/IOPlatformSerialNumber/{print $4; exit}')"
  MANUFACTURER="Apple"
  MODEL="$(sysctl -n hw.model)"
  OS="macOS $(sw_vers -productVersion)"
  CPU="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo Apple Silicon)"
  RAM_GB="$(( $(sysctl -n hw.memsize) / 1024 / 1024 / 1024 ))"
  STORAGE_GB="$(df -k / | awk 'NR==2{printf "%d", $2/1024/1024}')"
  IFACE="$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')"
  IP="$(ipconfig getifaddr "$IFACE" 2>/dev/null || true)"
  MAC="$(ifconfig "$IFACE" 2>/dev/null | awk '/ether/{print $2}')"
  FIRMWARE="$(system_profiler SPHardwareDataType 2>/dev/null | awk -F': ' '/System Firmware Version/{print $2}')"
  if fdesetup status 2>/dev/null | grep -q "On"; then ENCRYPTED=true; fi
  case "$MODEL" in MacBook*) CHASSIS=laptop ;; esac
else
  SERIAL="$(read_file /sys/class/dmi/id/product_serial)"
  [ -z "$SERIAL" ] && command -v dmidecode >/dev/null && SERIAL="$(dmidecode -s system-serial-number 2>/dev/null || true)"
  MANUFACTURER="$(read_file /sys/class/dmi/id/sys_vendor)"
  MODEL="$(read_file /sys/class/dmi/id/product_name)"
  FIRMWARE="$(read_file /sys/class/dmi/id/bios_version)"
  OS="$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -sr)"
  CPU="$(awk -F': ' '/model name/{print $2; exit}' /proc/cpuinfo || true)"
  RAM_GB="$(awk '/MemTotal/{printf "%.1f", $2/1024/1024}' /proc/meminfo)"
  STORAGE_GB="$(lsblk -b -d -n -o SIZE,TYPE 2>/dev/null | awk '$2=="disk"{s+=$1} END{printf "%d", s/1024/1024/1024}' || true)"
  IFACE=""; IP=""; MAC=""
  if command -v ip >/dev/null; then
    IFACE="$(ip route show default 2>/dev/null | awk '{print $5; exit}' || true)"
    [ -n "$IFACE" ] && IP="$(ip -4 -o addr show dev "$IFACE" 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1 || true)"
  fi
  [ -n "$IFACE" ] && MAC="$(read_file "/sys/class/net/$IFACE/address")"
  if lsblk -n -o TYPE 2>/dev/null | grep -q crypt; then ENCRYPTED=true; fi
  CT="$(read_file /sys/class/dmi/id/chassis_type)"
  case "$CT" in 8|9|10|11|12|14|30|31|32) CHASSIS=laptop ;; esac
fi

BODY=$(cat <<EOF
{"serial":"$(json_escape "${SERIAL:-}")","manufacturer":"$(json_escape "${MANUFACTURER:-}")","model":"$(json_escape "${MODEL:-}")","chassis":"$CHASSIS","hostname":"$(json_escape "$HOSTNAME_S" | tr 'A-Z' 'a-z')","ip_address":"$(json_escape "${IP:-}")","mac_address":"$(json_escape "${MAC:-}")","os":"$(json_escape "${OS:-}")","cpu":"$(json_escape "${CPU:-}")","ram_gb":"${RAM_GB:-}","storage_gb":"${STORAGE_GB:-}","firmware":"$(json_escape "${FIRMWARE:-}")","encrypted":$ENCRYPTED}
EOF
)

if [ "$DRY" = "--dry-run" ]; then echo "$BODY"; exit 0; fi

curl -fsS -X POST "${SERVER%/}/api/agent/report" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  --data "$BODY"
echo
