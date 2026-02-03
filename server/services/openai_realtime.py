import asyncio
import json
import os
import base64
import time
import ssl
import certifi
from typing import Optional, Callable, Dict, Any
import websockets
from websockets.client import WebSocketClientProtocol


class OpenAIRealtimeClient:
    """Client for OpenAI Realtime API with WebSocket connection."""

    def __init__(self, api_key: Optional[str] = None):
        self.api_key = api_key or os.getenv("OPENAI_API_KEY")
        if not self.api_key:
            raise ValueError("OpenAI API key is required")

        self.ws: Optional[WebSocketClientProtocol] = None
        self.url = "wss://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview-2024-12-17"
        self.is_connected = False

    async def connect(self) -> None:
        """Establish WebSocket connection to OpenAI Realtime API."""
        start_time = time.time()
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "OpenAI-Beta": "realtime=v1"
        }

        # Create SSL context with certifi certificates
        ssl_context = ssl.create_default_context(cafile=certifi.where())

        try:
            self.ws = await websockets.connect(
                self.url,
                extra_headers=headers,
                ssl=ssl_context,
                ping_interval=20,
                ping_timeout=20
            )
            self.is_connected = True
            latency = (time.time() - start_time) * 1000
            print(f"✓ Connected to OpenAI Realtime API (latency: {latency:.2f}ms)")
        except Exception as e:
            latency = (time.time() - start_time) * 1000
            print(f"✗ Failed to connect to OpenAI after {latency:.2f}ms: {e}")
            raise

    async def configure_session(
        self,
        voice: str = "alloy",
        instructions: str = "You are a helpful assistant. Be concise and conversational."
    ) -> None:
        """Configure the session with voice and VAD settings."""
        start_time = time.time()
        config = {
            "type": "session.update",
            "session": {
                "modalities": ["text", "audio"],
                "instructions": instructions,
                "voice": voice,
                "input_audio_format": "pcm16",
                "output_audio_format": "pcm16",
                "input_audio_transcription": {
                    "model": "whisper-1"
                },
                "turn_detection": None  # Disable server VAD for push-to-talk
            }
        }

        await self.send_event(config)
        latency = (time.time() - start_time) * 1000
        print(f"✓ Session configured with voice: {voice} (latency: {latency:.2f}ms)")

    async def send_event(self, event: Dict[str, Any]) -> None:
        """Send an event to OpenAI."""
        if not self.ws or not self.is_connected:
            raise RuntimeError("Not connected to OpenAI")

        try:
            await self.ws.send(json.dumps(event))
        except Exception as e:
            print(f"Error sending event: {e}")
            raise

    async def receive_event(self) -> Optional[Dict[str, Any]]:
        """Receive an event from OpenAI."""
        if not self.ws or not self.is_connected:
            return None

        try:
            message = await self.ws.recv()
            return json.loads(message)
        except websockets.exceptions.ConnectionClosed:
            print("OpenAI connection closed")
            self.is_connected = False
            return None
        except Exception as e:
            print(f"Error receiving event: {e}")
            return None

    async def append_audio(self, audio_base64: str) -> None:
        """Append audio data to the input buffer."""
        event = {
            "type": "input_audio_buffer.append",
            "audio": audio_base64
        }
        await self.send_event(event)

    async def commit_audio(self) -> None:
        """Commit the audio buffer and trigger response generation."""
        # Commit the audio buffer
        await self.send_event({"type": "input_audio_buffer.commit"})

        # Manually create a response (since server VAD is disabled for push-to-talk)
        await self.send_event({
            "type": "response.create",
            "response": {
                "modalities": ["text", "audio"]
            }
        })

    async def cancel_response(self) -> None:
        """Cancel the current response generation."""
        await self.send_event({"type": "response.cancel"})

    async def clear_audio_buffer(self) -> None:
        """Clear the input audio buffer."""
        await self.send_event({"type": "input_audio_buffer.clear"})

    async def close(self) -> None:
        """Close the WebSocket connection."""
        if self.ws:
            await self.ws.close()
            self.is_connected = False
            print("Disconnected from OpenAI Realtime API")

    async def listen(self, event_handler: Callable[[Dict[str, Any]], None]) -> None:
        """Listen for events from OpenAI and handle them with the provided callback."""
        while self.is_connected:
            event = await self.receive_event()
            if event:
                await event_handler(event)
            else:
                break
