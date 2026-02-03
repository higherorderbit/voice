# Realtime Voice Chat Application

A realtime voice chat application using Claude AI, OpenAI Whisper, and Cartesia TTS with Voice Activity Detection.

## Tech Stack

**Frontend:**
- React + Vite
- Voice Activity Detection (VAD)
- Web Audio API
- WebSocket client

**Backend:**
- Python + FastAPI
- WebSocket server
- OpenAI Whisper (speech-to-text)
- Anthropic Claude (LLM)
- Cartesia (text-to-speech streaming)

## Architecture

```
User speaks → VAD detects → Audio sent via WebSocket → Backend
                                                          ↓
                                                    Whisper transcribes
                                                          ↓
                                                    Claude responds (streaming)
                                                          ↓
                                                    Cartesia speaks (streaming)
                                                          ↓
Frontend ← Audio chunks via WebSocket ← Backend
```

## Setup Instructions

### Prerequisites

- Python 3.9+
- Node.js 18+
- API keys for:
  - OpenAI (Whisper)
  - Anthropic (Claude)
  - Cartesia (TTS)

### 1. Environment Variables

Your `.env` file should be in the root directory with:

```env
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
CARTESIA_API_KEY=...
```

### 2. Backend Setup

```bash
cd server

# Create virtual environment
python -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate

# Install dependencies
pip install -r requirements.txt

# Run the server
python main.py
```

Server will run on `http://localhost:8000`

### 3. Frontend Setup

```bash
cd client

# Install dependencies
npm install

# Run the development server
npm run dev
```

Frontend will run on `http://localhost:5173`

### 4. Usage

1. Open `http://localhost:5173` in your browser
2. Allow microphone permissions when prompted
3. Wait for VAD to initialize (takes a few seconds)
4. Start speaking - the app will automatically detect when you start and stop
5. The assistant will respond with both text and voice

## Features

- **Voice Activity Detection**: Automatically detects when you start/stop speaking
- **Streaming Responses**: See and hear the response as it's generated
- **Natural Conversation**: Turn-taking with automatic interruption handling
- **Real-time Transcription**: See your words transcribed in real-time
- **Low Latency**: Optimized pipeline for quick responses

## How It Works

1. **VAD Detection**: The frontend continuously monitors audio for speech
2. **Speech Capture**: When speech is detected, audio is recorded until silence
3. **Transcription**: Audio is sent to backend and transcribed via Whisper
4. **LLM Processing**: Transcription is sent to Claude for response generation
5. **Text-to-Speech**: Claude's response is streamed to Cartesia for TTS
6. **Audio Playback**: Audio chunks are played back in real-time

## Troubleshooting

**VAD not loading:**
- Check browser console for errors
- Ensure you're using a modern browser (Chrome/Edge recommended)
- Check internet connection (VAD models are loaded from CDN)

**No audio playback:**
- Check browser audio permissions
- Verify API keys are correct
- Check backend console for errors

**WebSocket connection fails:**
- Ensure backend is running on port 8000
- Check CORS settings in `main.py`
- Verify frontend is connecting to correct URL

**High latency:**
- Check your internet connection
- Consider using faster Claude models
- Optimize sentence buffering thresholds

## Customization

**Change Claude model:**
Edit `server/services/claude.py`:
```python
model="claude-3-5-sonnet-20241022"  # or claude-3-opus-20240229
```

**Change Cartesia voice:**
Edit `server/services/cartesia.py`:
```python
voice_id="..."  # Different voice ID
```

**Adjust VAD sensitivity:**
Edit `client/src/components/VoiceChat.jsx`:
```javascript
positiveSpeechThreshold: 0.6  // Higher = less sensitive
```

## Cost Estimates

For a 10-minute conversation:
- Whisper: ~$0.06
- Claude: ~$0.10-0.30
- Cartesia: Check their current pricing

Total: Less than $0.50 per 10-minute conversation

## License

MIT
