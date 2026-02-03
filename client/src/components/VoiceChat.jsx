import React, { useState, useEffect, useRef } from 'react'
import useVoiceChat from '../hooks/useVoiceChat'
import './VoiceChat.css'

function VoiceChat() {
  const [conversation, setConversation] = useState([])
  const [status, setStatus] = useState('Initializing...')
  const [isListening, setIsListening] = useState(false)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const conversationEndRef = useRef(null)
  const audioContextRef = useRef(null)
  const streamRef = useRef(null)
  const processorRef = useRef(null)
  const sourceRef = useRef(null)

  // VAD state
  const vadStateRef = useRef({
    isSpeechActive: false,
    speechFrames: 0,
    silenceFrames: 0,
    energyThreshold: 0.03,        // Normal threshold
    interruptThreshold: 0.05,     // Very low threshold for easy interruption
    minSpeechFrames: 5,           // Normal: minimum frames to start speech
    minInterruptFrames: 2,        // Very low: just 2 frames to interrupt
    maxSilenceFrames: 15,         // Frames of silence before ending speech
    prefixPadding: 3,             // Frames to include before speech
    audioBuffer: [],              // Buffer for prefix padding
    assistantSpeaking: false      // Track if assistant is speaking
  })

  const pendingUserMessageRef = useRef(null)

  const { sendAudio, sendAudioEnd, interrupt, isConnected } = useVoiceChat({
    onUserTranscript: (text) => {
      setConversation(prev => {
        // Find and update the pending user message
        if (pendingUserMessageRef.current) {
          const updated = prev.map(msg =>
            msg.id === pendingUserMessageRef.current
              ? { ...msg, text, transcribing: false }
              : msg
          )
          pendingUserMessageRef.current = null
          return updated
        }

        // Fallback: add as new message if no pending message found
        return [...prev, { role: 'user', text, timestamp: Date.now(), id: Date.now() }]
      })
    },
    onToken: (token, fullText) => {
      // Mark assistant as speaking
      vadStateRef.current.assistantSpeaking = true

      setConversation(prev => {
        const lastMsg = prev[prev.length - 1]

        if (lastMsg && lastMsg.role === 'assistant' && lastMsg.streaming) {
          // Update existing message - create new object
          return [
            ...prev.slice(0, -1),
            { ...lastMsg, text: fullText }
          ]
        } else {
          // Add new message
          return [...prev, { role: 'assistant', text: fullText, streaming: true, timestamp: Date.now() }]
        }
      })
    },
    onResponseComplete: () => {
      // Stop showing cursor when text generation is complete
      console.log('📝 Response complete - hiding cursor')
      setConversation(prev => {
        const lastMsg = prev[prev.length - 1]
        if (lastMsg && lastMsg.role === 'assistant' && lastMsg.streaming) {
          // Create new object with streaming = false
          return [
            ...prev.slice(0, -1),
            { ...lastMsg, streaming: false }
          ]
        }
        return prev
      })
    },
    onComplete: () => {
      // Mark assistant as finished speaking (audio done)
      vadStateRef.current.assistantSpeaking = false
      setStatus('Ready - Listening for speech')
    },
    onStatus: (msg) => setStatus(msg)
  })

  // Auto-scroll to bottom
  useEffect(() => {
    conversationEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [conversation])

  // Start continuous listening when connected
  useEffect(() => {
    if (isConnected && !isListening) {
      startListening()
    }

    return () => {
      stopListening()
    }
  }, [isConnected])

  const calculateEnergy = (audioData) => {
    // Calculate RMS (Root Mean Square) energy
    let sum = 0
    for (let i = 0; i < audioData.length; i++) {
      sum += audioData[i] * audioData[i]
    }
    return Math.sqrt(sum / audioData.length)
  }

  const startListening = async () => {
    if (isListening) return

    try {
      // Get microphone stream
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 24000,
          echoCancellation: true,
          noiseSuppression: true,
        }
      })
      streamRef.current = stream

      // Create audio context at 24kHz
      audioContextRef.current = new AudioContext({ sampleRate: 24000 })
      const source = audioContextRef.current.createMediaStreamSource(stream)
      sourceRef.current = source

      // Create script processor
      const processor = audioContextRef.current.createScriptProcessor(4096, 1, 1)
      processorRef.current = processor

      processor.onaudioprocess = (e) => {
        const vadState = vadStateRef.current
        const inputData = e.inputBuffer.getChannelData(0)
        const energy = calculateEnergy(inputData)

        // Handle interruption detection when assistant is speaking
        if (vadState.assistantSpeaking) {
          // Convert Float32 to PCM16 for potential use
          const pcm16 = new Int16Array(inputData.length)
          for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]))
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF
          }
          const bytes = new Uint8Array(pcm16.buffer)
          let binary = ''
          for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i])
          }
          const interruptBase64 = btoa(binary)

          // Use much higher threshold for interruption
          const isInterrupt = energy > vadState.interruptThreshold

          if (isInterrupt) {
            vadState.speechFrames++
            console.log(`🔊 Interrupt detection: energy=${energy.toFixed(4)}, frames=${vadState.speechFrames}/${vadState.minInterruptFrames}`)

            // Trigger interrupt after sustained loud speech
            if (vadState.speechFrames >= vadState.minInterruptFrames) {
              console.log('🛑 INTERRUPT TRIGGERED! Stopping assistant and starting new recording...')
              interrupt()
              vadState.assistantSpeaking = false
              vadState.speechFrames = 0
              vadState.silenceFrames = 0

              // Add placeholder user message immediately
              const messageId = Date.now()
              pendingUserMessageRef.current = messageId
              setConversation(prev => [...prev, {
                role: 'user',
                text: 'Transcribing...',
                transcribing: true,
                timestamp: messageId,
                id: messageId
              }])

              // Start new speech session immediately
              vadState.isSpeechActive = true
              setIsSpeaking(true)
              setStatus('🎤 Listening (interrupted)...')

              // Send the audio that triggered the interrupt
              sendAudio(interruptBase64)
            }
          } else {
            if (vadState.speechFrames > 0) {
              console.log(`🔇 Energy dropped: ${energy.toFixed(4)} < ${vadState.interruptThreshold}`)
            }
            vadState.speechFrames = 0
          }

          // Continue to return if we haven't triggered interrupt yet
          if (vadState.assistantSpeaking) {
            return
          }
          // If interrupt was triggered, fall through to normal VAD logic below
        }

        // Convert Float32 to PCM16
        const pcm16 = new Int16Array(inputData.length)
        for (let i = 0; i < inputData.length; i++) {
          const s = Math.max(-1, Math.min(1, inputData[i]))
          pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF
        }

        // Convert to base64
        const bytes = new Uint8Array(pcm16.buffer)
        let binary = ''
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i])
        }
        const base64 = btoa(binary)

        // Normal VAD logic (when assistant is not speaking)
        const isSpeech = energy > vadState.energyThreshold

        if (isSpeech) {
          vadState.speechFrames++
          vadState.silenceFrames = 0

          // Start speech detection
          if (!vadState.isSpeechActive && vadState.speechFrames >= vadState.minSpeechFrames) {
            vadState.isSpeechActive = true
            setIsSpeaking(true)
            setStatus('🎤 Listening...')

            // Send buffered audio (prefix padding)
            vadState.audioBuffer.forEach(bufferedAudio => {
              sendAudio(bufferedAudio)
            })
            vadState.audioBuffer = []
          }

          // Send audio if speech is active
          if (vadState.isSpeechActive) {
            sendAudio(base64)
          } else {
            // Buffer audio for prefix padding
            vadState.audioBuffer.push(base64)
            if (vadState.audioBuffer.length > vadState.prefixPadding) {
              vadState.audioBuffer.shift()
            }
          }
        } else {
          vadState.speechFrames = 0

          if (vadState.isSpeechActive) {
            vadState.silenceFrames++

            // Continue sending audio during silence period
            sendAudio(base64)

            // End speech detection after sustained silence
            if (vadState.silenceFrames >= vadState.maxSilenceFrames) {
              vadState.isSpeechActive = false
              vadState.silenceFrames = 0
              setIsSpeaking(false)
              setStatus('Processing...')

              // Add placeholder user message immediately
              const messageId = Date.now()
              pendingUserMessageRef.current = messageId
              setConversation(prev => [...prev, {
                role: 'user',
                text: 'Transcribing...',
                transcribing: true,
                timestamp: messageId,
                id: messageId
              }])

              // Signal end of speech
              sendAudioEnd()
            }
          } else {
            // Buffer audio for prefix padding
            vadState.audioBuffer.push(base64)
            if (vadState.audioBuffer.length > vadState.prefixPadding) {
              vadState.audioBuffer.shift()
            }
          }
        }
      }

      // Connect audio pipeline
      source.connect(processor)
      processor.connect(audioContextRef.current.destination)

      setIsListening(true)
      setStatus('Ready - Listening for speech')

    } catch (error) {
      console.error('Error starting listening:', error)
      setStatus('Error: Could not access microphone')
    }
  }

  const stopListening = () => {
    if (!isListening) return

    setIsListening(false)
    setIsSpeaking(false)

    // Disconnect audio pipeline
    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }
    if (sourceRef.current) {
      sourceRef.current.disconnect()
      sourceRef.current = null
    }

    // Stop tracks
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop())
      streamRef.current = null
    }

    // Close audio context
    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }

    // Reset VAD state
    vadStateRef.current.isSpeechActive = false
    vadStateRef.current.speechFrames = 0
    vadStateRef.current.silenceFrames = 0
    vadStateRef.current.audioBuffer = []
  }

  return (
    <div className="voice-chat">
      <div className="header">
        <h1>Voice Chat</h1>
        <div className={`status ${isConnected ? 'connected' : 'disconnected'}`}>
          {isConnected ? '🟢 Connected' : '🔴 Disconnected'}
        </div>
      </div>

      <div className="conversation">
        {conversation.length === 0 && (
          <div className="empty-state">
            <p>Start speaking to begin the conversation</p>
            <p className="hint">Voice activity detection is active</p>
          </div>
        )}

        {conversation.map((msg, idx) => (
          <div key={idx} className={`message ${msg.role}`}>
            <div className="message-role">
              {msg.role === 'user' ? '👤 You' : '🤖 Assistant'}
            </div>
            <div className="message-text">
              {msg.transcribing ? (
                <span style={{ opacity: 0.5, fontStyle: 'italic' }}>Transcribing...</span>
              ) : (
                <>
                  {msg.text}
                  {msg.streaming && <span className="cursor">▊</span>}
                </>
              )}
            </div>
          </div>
        ))}

        <div ref={conversationEndRef} />
      </div>

      <div className="controls">
        <div className={`vad-indicator ${isSpeaking ? 'active' : ''}`}>
          {isSpeaking ? '🎤 Speaking' : '👂 Listening'}
        </div>
        <div className="status-text">{status}</div>
      </div>
    </div>
  )
}

export default VoiceChat
