# How the pictures were made

`tools/screenshots.py` runs the commands below in the two projects in `examples/` and draws what they printed.
Nothing is edited.

```sh
npm ci --ignore-scripts
npm install --global .
(cd examples/package-fault && npm ci --ignore-scripts)
(cd examples/setup-fault && npm ci --ignore-scripts)
pip install pillow==13.0.0
python tools/screenshots.py
```

It needs macOS, because it uses the system font Menlo.

| Picture                                 | Folder                   | Commands                                                            |
| --------------------------------------- | ------------------------ | ------------------------------------------------------------------- |
| `package-fault-*.png`                   | `examples/package-fault` | `tail -n 2 app.ts`, `npx tsc && echo "tsc: no errors"`, `typesgone` |
| `social-preview.png` (first lines only) | `examples/package-fault` | `typesgone`                                                         |
| `setup-fault-*.png`                     | `examples/setup-fault`   | as in the first row                                                 |
