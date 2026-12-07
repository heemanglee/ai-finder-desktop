# PDF fixtures

Printed from the HTML file of the same name with Chrome on macOS:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
  --no-pdf-header-footer --print-to-pdf="$PWD/<name>.pdf" "file://$PWD/<name>.html"
```

- `apple-sd-gothic-neo-only.pdf`: set in Apple SD Gothic Neo alone. Chrome writes its space as
  U+0001, so the extracted words are glued together unless control characters become spaces.
- `arial-first.pdf`: Arial first, Korean falls back to Apple SD Gothic Neo. Spaces extract normally.
- `image-only.pdf`: shapes and no text, like a scanned page without a text layer.
