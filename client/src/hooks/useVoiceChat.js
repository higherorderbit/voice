import { useEffect, useRef, useState } from 'react'

const WS_URL = 'ws://localhost:8000/ws'

function useVoiceChat({ onUserTranscript, onToken, onResponseComplete, onComplete, onStatus }) {
  const wsRef = useRef(null)
  const [isConnected, setIsConnected] = useState(false)
  const audioContextRef = useRef(null)
  const audioQueueRef = useRef([])
  const isPlayingRef = useRef(false)
  const nextPlayTimeRef = useRef(0)
  const shouldReconnectRef = useRef(true)
  const activeSourcesRef = useRef([])
  const assistantTextRef = useRef('')

  useEffect(() => {
    shouldReconnectRef.current = true
    connectWebSocket()

    // Initialize AudioContext for playback (24kHz for OpenAI PCM16)
    audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)({
      sampleRate: 24000
    })

    return () => {
      shouldReconnectRef.current = false
      if (wsRef.current) {
        wsRef.current.close()
        wsRef.current = null
      }
      if (audioContextRef.current) {
        audioContextRef.current.close()
      }
    }
  }, [])

  const connectWebSocket = () => {
    const ws = new WebSocket(WS_URL)

    ws.onopen = () => {
      console.log('WebSocket connected')
      setIsConnected(true)
      onStatus?.('Connected - Ready')
    }

    ws.onmessage = async (event) => {
      const message = JSON.parse(event.data)

      switch (message.type) {
        case 'user_transcript':
          // User's transcribed speech from OpenAI
          onUserTranscript?.(message.text)
          break

        case 'token':
          // Assistant text streaming
          assistantTextRef.current += message.text
          onToken?.(message.text, assistantTextRef.current)
          break

        case 'audio':
          // PCM16 audio from OpenAI
          const pcm16Data = base64ToPCM16(message.data)
          const float32Data = pcm16ToFloat32(pcm16Data)
          audioQueueRef.current.push(float32Data)
          console.log(`📥 Audio chunk received. Queue: ${audioQueueRef.current.length}, Playing: ${isPlayingRef.current}`)

          // Start playing if we have enough buffered
          if (!isPlayingRef.current && audioQueueRef.current.length >= 2) {
            console.log('▶️  Starting audio playback')
            playNextAudioChunk()
          }
          break

        case 'complete':
          // Response generation complete - hide cursor immediately
          console.log(`✅ Response complete. Queue: ${audioQueueRef.current.length}, Playing: ${isPlayingRef.current}, Active sources: ${activeSourcesRef.current.length}`)
          assistantTextRef.current = ''

          // Call onResponseComplete immediately to hide the streaming cursor
          onResponseComplete?.()

          // If no audio is playing and queue is empty, call onComplete immediately
          if (!isPlayingRef.current && audioQueueRef.current.length === 0 && activeSourcesRef.current.length === 0) {
            console.log('🏁 No audio playing, calling onComplete immediately')
            onComplete?.()
          } else {
            console.log('⏳ Waiting for audio to finish playing...')
          }
          break

        case 'status':
          onStatus?.(message.message)
          break

        case 'error':
          console.error('Server error:', message.message)
          onStatus?.(`Error: ${message.message}`)
          break
      }
    }

    ws.onerror = (error) => {
      console.error('WebSocket error:', error)
      setIsConnected(false)
      onStatus?.('Connection error')
    }

    ws.onclose = () => {
      console.log('WebSocket disconnected')
      setIsConnected(false)
      onStatus?.('Disconnected')

      // Reconnect if we should
      if (shouldReconnectRef.current) {
        setTimeout(() => {
          if (shouldReconnectRef.current) {
            console.log('Attempting to reconnect...')
            connectWebSocket()
          }
        }, 3000)
      }
    }

    wsRef.current = ws
  }

  const playNextAudioChunk = async () => {
    console.log(`🎵 playNextAudioChunk called. Queue: ${audioQueueRef.current.length}, Active sources: ${activeSourcesRef.current.length}`)

    if (audioQueueRef.current.length === 0) {
      isPlayingRef.current = false
      console.log('⏹️  No more chunks in queue')

      // If no more audio in queue and all sources finished, mark assistant as done
      if (activeSourcesRef.current.length === 0) {
        console.log('🏁 No active sources, calling onComplete')
        onComplete?.()
      }
      return
    }

    isPlayingRef.current = true
    console.log(`▶️  Processing ${audioQueueRef.current.length} chunks`)

    try {
      const context = audioContextRef.current
      const currentTime = context.currentTime

      // Initialize next play time
      if (nextPlayTimeRef.current < currentTime) {
        nextPlayTimeRef.current = currentTime
      }

      // Process all queued chunks
      while (audioQueueRef.current.length > 0) {
        const float32Data = audioQueueRef.current.shift()

        // Create AudioBuffer from Float32 data
        const audioBuffer = context.createBuffer(1, float32Data.length, 24000)
        audioBuffer.getChannelData(0).set(float32Data)

        // Create and schedule source
        const source = context.createBufferSource()
        source.buffer = audioBuffer
        source.connect(context.destination)

        // Track active source for interruption
        activeSourcesRef.current.push(source)

        // Remove from active list when done
        source.onended = () => {
          const index = activeSourcesRef.current.indexOf(source)
          if (index > -1) {
            activeSourcesRef.current.splice(index, 1)
          }
          console.log(`🔊 Audio source ended. Remaining sources: ${activeSourcesRef.current.length}, Queue: ${audioQueueRef.current.length}, Playing: ${isPlayingRef.current}`)

          // If this was the last source and queue is empty, trigger completion
          if (activeSourcesRef.current.length === 0 && audioQueueRef.current.length === 0 && !isPlayingRef.current) {
            console.log('🏁 All audio finished, calling onComplete')
            onComplete?.()
          }
        }

        // Schedule for gapless playback
        source.start(nextPlayTimeRef.current)
        nextPlayTimeRef.current += audioBuffer.duration

        // Yield to event loop
        await new Promise(resolve => setTimeout(resolve, 0))
      }

      isPlayingRef.current = false
    } catch (error) {
      console.error('Error playing audio:', error)
      isPlayingRef.current = false
    }
  }

  const sendAudio = (base64PCM16) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      console.error('WebSocket not connected')
      return
    }

    wsRef.current.send(JSON.stringify({
      type: 'audio',
      data: base64PCM16
    }))
  }

  const sendAudioEnd = () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      console.error('WebSocket not connected')
      return
    }

    wsRef.current.send(JSON.stringify({
      type: 'audio_end'
    }))
  }

  const interrupt = () => {
    console.log('🛑 INTERRUPT CALLED - Stopping audio playback')
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      console.log('❌ WebSocket not open, cannot send interrupt')
      return
    }

    console.log(`Stopping ${activeSourcesRef.current.length} active sources, clearing ${audioQueueRef.current.length} queued chunks`)

    // Stop all currently playing/scheduled audio sources
    activeSourcesRef.current.forEach(source => {
      try {
        source.stop()
      } catch (e) {
        // Already stopped or not started
      }
    })
    activeSourcesRef.current = []

    // Clear audio queue and reset playback state
    audioQueueRef.current = []
    isPlayingRef.current = false
    nextPlayTimeRef.current = 0

    // Notify server to cancel response
    wsRef.current.send(JSON.stringify({
      type: 'interrupt'
    }))
    console.log('✅ Interrupt sent to server')
  }

  return {
    sendAudio,
    sendAudioEnd,
    interrupt,
    isConnected
  }
}

// Convert base64 to PCM16 (Int16Array)
function base64ToPCM16(base64) {
  const binaryString = window.atob(base64)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return new Int16Array(bytes.buffer)
}

// Convert PCM16 (Int16) to Float32 for Web Audio API
function pcm16ToFloat32(pcm16Data) {
  const float32Data = new Float32Array(pcm16Data.length)
  for (let i = 0; i < pcm16Data.length; i++) {
    // Normalize Int16 to Float32 [-1.0, 1.0]
    float32Data[i] = pcm16Data[i] / (pcm16Data[i] < 0 ? 0x8000 : 0x7FFF)
  }
  return float32Data
}

export default useVoiceChat
