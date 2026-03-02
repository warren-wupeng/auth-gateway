#!/bin/bash
# deploy-audio.sh - Add new audio briefing to auth-gateway
# Usage: ./scripts/deploy-audio.sh <mp3-file> [title] [category]
#
# Examples:
#   ./scripts/deploy-audio.sh ~/morning-brief-20260301.mp3 "早间简报 2026-03-01" briefing
#   ./scripts/deploy-audio.sh ~/interview-prep.mp3 "面试准备" interview

set -e

MP3_FILE="$1"
TITLE="${2:-$(basename "$MP3_FILE" .mp3 | tr '-_' '  ')}"
CATEGORY="${3:-briefing}"
DATE=$(date +%Y-%m-%d)

if [ -z "$MP3_FILE" ] || [ ! -f "$MP3_FILE" ]; then
  echo "Usage: $0 <mp3-file> [title] [category]"
  echo "  category: briefing | interview | zoey-talk | other"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"
AUDIO_DIR="$REPO_DIR/public/briefings/audio"
FILENAME="$(basename "$MP3_FILE")"

echo "=== Deploying Audio to Auth Gateway ==="
echo "File:     $MP3_FILE"
echo "Title:    $TITLE"
echo "Category: $CATEGORY"
echo "Date:     $DATE"
echo ""

# Copy file
cp "$MP3_FILE" "$AUDIO_DIR/$FILENAME"
echo "[OK] Copied to public/briefings/audio/$FILENAME"

# Update manifest
cd "$REPO_DIR"
python3 -c "
import json
with open('$AUDIO_DIR/manifest.json','r') as f:
    m = json.load(f)
entry = {
    'file': '$FILENAME',
    'title': '$TITLE',
    'category': '$CATEGORY',
    'date': '$DATE',
    'duration': '--'
}
# Remove existing entry with same file
m = [x for x in m if x['file'] != '$FILENAME']
# Add new entry at beginning
m.insert(0, entry)
with open('$AUDIO_DIR/manifest.json','w') as f:
    json.dump(m, f, ensure_ascii=False, indent=2)
print('[OK] Updated manifest.json')
"

# Git commit and push
git add "public/briefings/audio/$FILENAME" "public/briefings/audio/manifest.json"
git commit -m "Add audio: $TITLE ($DATE)"
git push

echo ""
echo "=== Deployed ==="
echo "After 'fly deploy', audio will be available at briefings.wupeng.tech"
