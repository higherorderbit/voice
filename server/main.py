from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import asyncio
import json
import os
import time
import sys
import logging
from dotenv import load_dotenv
from services.openai_realtime import OpenAIRealtimeClient

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[logging.StreamHandler(sys.stdout)]
)
logger = logging.getLogger(__name__)

# Force unbuffered output
sys.stdout.reconfigure(line_buffering=True)
sys.stderr.reconfigure(line_buffering=True)

load_dotenv()

app = FastAPI(title="Voice Chat API with OpenAI Realtime")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class SessionManager:
    """Manages a bidirectional relay between frontend and OpenAI Realtime API."""

    def __init__(self, frontend_ws: WebSocket):
        self.frontend_ws = frontend_ws
        self.openai_client: OpenAIRealtimeClient = None
        self.openai_task: asyncio.Task = None
        self.is_running = False

        # Latency tracking
        self.request_start_time = None
        self.first_response_time = None
        self.first_audio_time = None
        self.first_transcript_time = None
        self.audio_chunk_count = 0
        self.transcript_token_count = 0

    async def start(self):
        """Initialize OpenAI connection and start relay tasks."""
        logger.info("🚀 SessionManager.start() called")
        sys.stdout.flush()
        try:
            # Create and connect OpenAI client
            logger.info("📡 Creating OpenAI client...")
            sys.stdout.flush()
            self.openai_client = OpenAIRealtimeClient()

            logger.info("🔌 Connecting to OpenAI...")
            sys.stdout.flush()
            await self.openai_client.connect()

            # Configure session with alloy voice
            logger.info("⚙️  Configuring session...")
            sys.stdout.flush()
            await self.openai_client.configure_session(
                voice="alloy",
                instructions="You are a helpful, friendly voice assistant. Keep responses concise and conversational."
            )

            # Send connection status to frontend
            logger.info("📤 Sending connection status to frontend...")
            sys.stdout.flush()
            await self.send_to_frontend({
                "type": "status",
                "message": "Connected to OpenAI"
            })

            self.is_running = True
            logger.info("✅ Session initialized successfully")
            sys.stdout.flush()

            # Start listening to OpenAI events
            self.openai_task = asyncio.create_task(self.relay_openai_to_frontend())

            # Listen to frontend messages (blocking)
            logger.info("👂 Listening for frontend messages...")
            sys.stdout.flush()
            await self.relay_frontend_to_openai()

        except Exception as e:
            logger.error(f"❌ Session error: {e}", exc_info=True)
            sys.stdout.flush()
            await self.send_to_frontend({
                "type": "error",
                "message": f"Session error: {str(e)}"
            })
        finally:
            logger.info("🧹 Cleaning up session...")
            sys.stdout.flush()
            await self.cleanup()

    async def relay_frontend_to_openai(self):
        """Relay messages from frontend to OpenAI."""
        try:
            while self.is_running:
                # Receive from frontend
                data = await self.frontend_ws.receive_text()
                message = json.loads(data)

                message_type = message.get("type")
                print(f"📨 Received from frontend: {message_type}")

                if message_type == "audio":
                    # Stream audio to OpenAI
                    audio_data = message.get("data")
                    if audio_data:
                        await self.openai_client.append_audio(audio_data)

                elif message_type == "audio_end":
                    # Commit audio and trigger response
                    self.request_start_time = time.time()
                    self.first_response_time = None
                    self.first_audio_time = None
                    self.first_transcript_time = None
                    self.audio_chunk_count = 0
                    self.transcript_token_count = 0
                    print(f"⏱️  Request started - awaiting OpenAI response")
                    await self.openai_client.commit_audio()

                elif message_type == "interrupt":
                    # Cancel current response and clear buffer
                    await self.openai_client.cancel_response()
                    await self.openai_client.clear_audio_buffer()

                elif message_type == "clear_buffer":
                    # Clear audio buffer without canceling
                    await self.openai_client.clear_audio_buffer()

        except WebSocketDisconnect:
            print("Frontend disconnected")
            self.is_running = False
        except Exception as e:
            print(f"Error in frontend relay: {e}")
            self.is_running = False

    async def relay_openai_to_frontend(self):
        """Relay events from OpenAI to frontend."""
        try:
            while self.is_running and self.openai_client.is_connected:
                event = await self.openai_client.receive_event()

                if not event:
                    break

                event_type = event.get("type")
                logger.info(f"📥 OpenAI event: {event_type}")
                sys.stdout.flush()

                # Handle different event types
                if event_type == "session.created":
                    print("OpenAI session created")

                elif event_type == "session.updated":
                    print("OpenAI session updated")

                elif event_type == "input_audio_buffer.speech_started":
                    # User started speaking
                    await self.send_to_frontend({
                        "type": "status",
                        "message": "Listening..."
                    })

                elif event_type == "input_audio_buffer.speech_stopped":
                    # User stopped speaking
                    await self.send_to_frontend({
                        "type": "status",
                        "message": "Processing..."
                    })

                elif event_type == "input_audio_buffer.committed":
                    if self.request_start_time and not self.first_response_time:
                        self.first_response_time = time.time()
                        ttfr = (self.first_response_time - self.request_start_time) * 1000
                        print(f"⚡ Time to first response event: {ttfr:.2f}ms (audio buffer committed)")

                elif event_type == "conversation.item.created":
                    # New conversation item created
                    item = event.get("item", {})
                    if item.get("role") == "user":
                        # User message (transcription if available)
                        pass

                elif event_type == "response.created":
                    # OpenAI started generating response
                    logger.info(f"📋 Response created event: {event}")
                    sys.stdout.flush()
                    if self.request_start_time and not self.first_response_time:
                        self.first_response_time = time.time()
                        ttfr = (self.first_response_time - self.request_start_time) * 1000
                        print(f"⚡ Time to response creation: {ttfr:.2f}ms")

                elif event_type == "response.audio_transcript.delta":
                    # Stream assistant text
                    if self.request_start_time and not self.first_transcript_time:
                        self.first_transcript_time = time.time()
                        ttft = (self.first_transcript_time - self.request_start_time) * 1000
                        print(f"📝 Time to first transcript token: {ttft:.2f}ms")

                    delta = event.get("delta", "")
                    self.transcript_token_count += len(delta)
                    await self.send_to_frontend({
                        "type": "token",
                        "text": delta
                    })

                elif event_type == "response.audio.delta":
                    # Stream assistant audio
                    if self.request_start_time and not self.first_audio_time:
                        self.first_audio_time = time.time()
                        ttfa = (self.first_audio_time - self.request_start_time) * 1000
                        print(f"🔊 Time to first audio chunk: {ttfa:.2f}ms")

                    delta = event.get("delta")
                    if delta:
                        self.audio_chunk_count += 1
                        await self.send_to_frontend({
                            "type": "audio",
                            "data": delta
                        })

                elif event_type == "response.audio_transcript.done":
                    # Full transcript available
                    transcript = event.get("transcript", "")
                    print(f"Assistant transcript: {transcript}")

                elif event_type == "response.done":
                    # Response complete
                    logger.info(f"📋 Response done event: {event}")
                    sys.stdout.flush()
                    if self.request_start_time:
                        total_time = (time.time() - self.request_start_time) * 1000
                        print(f"✅ Total response time: {total_time:.2f}ms")
                        print(f"   📊 Audio chunks: {self.audio_chunk_count}, Transcript chars: {self.transcript_token_count}")
                        self.request_start_time = None

                    await self.send_to_frontend({
                        "type": "complete"
                    })
                    await self.send_to_frontend({
                        "type": "status",
                        "message": "Ready"
                    })

                elif event_type == "error":
                    # Error from OpenAI
                    error = event.get("error", {})
                    error_message = error.get("message", "Unknown error")
                    print(f"OpenAI error: {error_message}")
                    await self.send_to_frontend({
                        "type": "error",
                        "message": error_message
                    })

                elif event_type == "conversation.item.input_audio_transcription.completed":
                    # User input transcription
                    transcript = event.get("transcript", "")
                    if transcript:
                        await self.send_to_frontend({
                            "type": "user_transcript",
                            "text": transcript
                        })

        except Exception as e:
            print(f"Error in OpenAI relay: {e}")
        finally:
            self.is_running = False

    async def send_to_frontend(self, message: dict):
        """Send a message to the frontend WebSocket."""
        try:
            await self.frontend_ws.send_json(message)
        except Exception as e:
            print(f"Error sending to frontend: {e}")

    async def cleanup(self):
        """Clean up resources."""
        self.is_running = False

        if self.openai_task and not self.openai_task.done():
            self.openai_task.cancel()

        if self.openai_client:
            await self.openai_client.close()


@app.get("/")
async def root():
    return {
        "message": "Voice Chat API with OpenAI Realtime",
        "status": "running",
        "endpoints": {
            "websocket": "/ws"
        }
    }


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    logger.info("🔌 Frontend WebSocket connected")
    sys.stdout.flush()

    try:
        # Create session manager and start relay
        logger.info("🎯 Creating SessionManager...")
        sys.stdout.flush()
        session = SessionManager(websocket)
        logger.info("▶️  Starting session...")
        sys.stdout.flush()
        await session.start()

    except WebSocketDisconnect:
        logger.info("❌ WebSocket disconnected")
        sys.stdout.flush()
    except Exception as e:
        logger.error(f"💥 WebSocket error: {e}", exc_info=True)
        sys.stdout.flush()
        try:
            await websocket.send_json({
                "type": "error",
                "message": str(e)
            })
        except:
            pass
    finally:
        logger.info("🔚 WebSocket connection closed")
        sys.stdout.flush()


if __name__ == "__main__":
    import uvicorn
    print("Starting Voice Chat API server...")
    print("WebSocket endpoint: ws://localhost:8000/ws")
    uvicorn.run(app, host="0.0.0.0", port=8000)
