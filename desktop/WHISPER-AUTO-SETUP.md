# Automatic local Whisper setup

The Windows launcher now prepares whisper.cpp on first start without requiring PowerShell.

- Downloads the official whisper.cpp Windows x64 CPU archive (build b5454).
- Verifies the archive with SHA-256 before extraction.
- Downloads the ggml-base speech model to the app's user-data folder.
- Starts whisper-server on 127.0.0.1:8178 and reuses it for local transcription.
- Converts captured system audio to mono 16 kHz WAV before sending it to the local server.
- Keeps the runtime and model outside the installer so the installer remains small. The first setup needs an internet connection (about 150 MB); later runs are local/offline.

Ollama and the qwen2.5:3b model remain separate and unchanged.
