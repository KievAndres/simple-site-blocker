#!/usr/bin/env bash
# Regenerates the PNG icons used by the extension from icons/icon.svg.
# Requires rsvg-convert (librsvg) or ImageMagick's `magick`/`convert`.
set -euo pipefail

cd "$(dirname "$0")/.."

render() {
  local size="$1"
  local out="icons/icon-${size}.png"

  if command -v rsvg-convert >/dev/null 2>&1; then
    rsvg-convert --width "${size}" --height "${size}" icons/icon.svg --output "${out}"
  elif command -v magick >/dev/null 2>&1; then
    magick -background none -density 384 icons/icon.svg -resize "${size}x${size}" "${out}"
  elif command -v convert >/dev/null 2>&1; then
    convert -background none -density 384 icons/icon.svg -resize "${size}x${size}" "${out}"
  else
    echo "No SVG renderer found. Install librsvg (rsvg-convert) or ImageMagick." >&2
    exit 1
  fi

  echo "Created ${out}"
}

for size in 16 32 48 128; do
  render "${size}"
done
