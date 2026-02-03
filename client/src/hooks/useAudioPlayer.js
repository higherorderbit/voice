import { useRef, useCallback } from 'react'

function useAudioPlayer() {
  const audioContextRef = useRef(null)
  const audioQueueRef = useRef([])
  const isPlayingRef = useRef(false)

  const initAudioContext = useCallback(() => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)({
        sampleRate: 24000
      })
    }
    return audioContextRef.current
  }, [])

  const playAudio = useCallback(async (audioBuffer) => {
    const context = initAudioContext()

    // Queue the audio
    audioQueueRef.current.push(audioBuffer)

    // Start playing if not already
    if (!isPlayingRef.current) {
      playNextChunk()
    }
  }, [])

  const playNextChunk = async () => {
    if (audioQueueRef.current.length === 0) {
      isPlayingRef.current = false
      return
    }

    isPlayingRef.current = true
    const audioData = audioQueueRef.current.shift()

    try {
      const context = audioContextRef.current

      // Convert raw PCM to AudioBuffer
      const floatArray = new Float32Array(audioData)
      const audioBuffer = context.createBuffer(1, floatArray.length, 24000)
      audioBuffer.getChannelData(0).set(floatArray)

      // Create source and play
      const source = context.createBufferSource()
      source.buffer = audioBuffer
      source.connect(context.destination)

      source.onended = () => {
        playNextChunk()
      }

      source.start()
    } catch (error) {
      console.error('Error playing audio chunk:', error)
      playNextChunk() // Continue to next chunk
    }
  }

  const stopAll = useCallback(() => {
    audioQueueRef.current = []
    isPlayingRef.current = false
  }, [])

  return {
    playAudio,
    stopAll
  }
}

export default useAudioPlayer
