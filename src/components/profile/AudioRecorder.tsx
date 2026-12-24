import React, { useState, useRef, useEffect } from 'react';
import { Mic, Square, Play, Pause, Trash2, Check } from 'lucide-react';
import { UiElement, trackProps, hostScreen, type ViewableScreen } from '../../lib/analytics/analytics';

interface AudioRecorderProps {
  onSave: (blob: Blob) => void;
  onCancel: () => void;
  /** Host screen for the SHARED voice-recorder signals (defaults to a best-effort route lookup). */
  context?: ViewableScreen;
}

const MAX_RECORDING_TIME = 30; // 30 seconds

export function AudioRecorder({ onSave, onCancel, context }: AudioRecorderProps) {
  const recorderContext = context ?? hostScreen();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const [isRecording, setIsRecording] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const [playbackTime, setPlaybackTime] = useState(0);
  
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);

  const stopTimer = useRef<number | undefined>(undefined);

  // Clean up
  const releaseMicrophone = () => {
    window.clearTimeout(stopTimer.current);
    if (timerRef.current != null) clearInterval(timerRef.current);
    if (animationFrameRef.current != null) cancelAnimationFrame(animationFrameRef.current);
    mediaRecorderRef.current?.stream.getTracks().forEach((track) => track.stop());
    mediaRecorderRef.current = null;
    void audioContextRef.current?.close();
    audioContextRef.current = null;
    analyserRef.current = null;
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const recorder = mediaRecorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        if (recorder.state === 'recording') recorder.stop();
      }
      releaseMicrophone();
    };
  }, []);

  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  useEffect(() => {
    // The canvas exists only once the recording state has rendered.
    if (isRecording) drawVisualizer();
  }, [isRecording]);

  const drawVisualizer = () => {
    if (!canvasRef.current || !analyserRef.current) return;
    
    const canvas = canvasRef.current;
    const canvasCtx = canvas.getContext('2d');
    if (!canvasCtx) return;

    const analyser = analyserRef.current;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const draw = () => {
      animationFrameRef.current = requestAnimationFrame(draw);

      // Use frequency data for vertical bars instead of an oscilloscope line
      analyser.getByteFrequencyData(dataArray);

      canvasCtx.clearRect(0, 0, canvas.width, canvas.height);

      const barWidth = (canvas.width / bufferLength) - 1;
      let barHeight;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        barHeight = Math.max(2, dataArray[i] * canvas.height / 255);

        canvasCtx.fillStyle = 'rgb(220, 38, 38)'; // Red color for recording
        canvasCtx.fillRect(x, (canvas.height - barHeight) / 2, barWidth, barHeight);

        x += barWidth + 1;
      }
    };

    draw();
  };

  const startRecording = async () => {
    if (starting || isRecording) return;
    setStarting(true);
    setError('');
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      
      // Set up AudioContext for visualizer
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      const audioContext = new AudioContextClass();
      audioContextRef.current = audioContext;
      const analyser = audioContext.createAnalyser();
      analyserRef.current = analyser;
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);
      analyser.fftSize = 256; // Smaller fftSize for fewer, wider frequency bars

      const mp4 = MediaRecorder.isTypeSupported?.('audio/mp4');
      const mediaRecorder = mp4 ? new MediaRecorder(stream, { mimeType: 'audio/mp4' }) : new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const type = (mediaRecorder.mimeType || audioChunksRef.current[0]?.type || 'audio/mp4').split(';')[0];
        const audioBlob = new Blob(audioChunksRef.current, { type });
        setAudioBlob(audioBlob);
        setAudioUrl(URL.createObjectURL(audioBlob));
        releaseMicrophone();
      };

      mediaRecorder.start(200);
      // Leave one recorder timeslice for the final encoded packet. The server measures playback.
      stopTimer.current = window.setTimeout(() => {
        if (mediaRecorder.state === 'recording') {
          mediaRecorder.stop();
          setIsRecording(false);
        }
      }, MAX_RECORDING_TIME * 1000 - 200);
      setIsRecording(true);
      setRecordingTime(0);
      setPlaybackTime(0);
      
      timerRef.current = window.setInterval(() => {
        setRecordingTime((prev) => prev + 1);
      }, 1000);

    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      releaseMicrophone();
      if (mounted.current) setError('Couldn’t start recording. Check microphone access and try again.');
    } finally {
      if (mounted.current) setStarting(false);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const togglePlayback = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      const audio = audioRef.current;
      void audio.play().then(() => {
        if (audioRef.current === audio && !audio.paused) setIsPlaying(true);
      }).catch(error => {
        if (audioRef.current === audio && error?.name !== 'AbortError') {
          setIsPlaying(false);
          setError('This recording could not be played. Record a new voice note.');
        }
      });
    }
  };

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      setPlaybackTime(Math.floor(audioRef.current.currentTime));
    }
  };

  const handleEnded = () => {
    setIsPlaying(false);
    setPlaybackTime(0);
  };

  const handleSave = () => {
    if (audioBlob) {
      onSave(audioBlob);
    }
  };

  const handleDiscard = () => {
    setIsPlaying(false);
    setAudioBlob(null);
    setAudioUrl(null);
    setRecordingTime(0);
    setPlaybackTime(0);
    audioChunksRef.current = [];
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (Math.floor(seconds % 60)).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  return (
    <div className="flex flex-col gap-4 p-3 rounded-xl border border-border bg-surface">
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {!audioBlob ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center flex-wrap gap-1 justify-between">
            <span className="text-xs font-semibold text-text-secondary">
              {isRecording ? 'Recording...' : 'Ready to record'}
            </span>
            <span className={`text-xs font-bold font-mono ${isRecording ? 'text-red-500' : 'text-text'}`}>
              {formatTime(recordingTime)} / {formatTime(MAX_RECORDING_TIME)}
            </span>
          </div>
          
          <div className="h-16 w-full bg-surface-card border border-border overflow-hidden rounded-lg relative flex items-center justify-center">
            {isRecording ? (
              <>
                <canvas ref={canvasRef} width="400" height="64" className="w-full h-full object-cover" />
                <div 
                  className="absolute top-0 bottom-0 left-0 bg-red-500/10 border-r-2 border-red-500 transition-all duration-1000 ease-linear pointer-events-none"
                  style={{ width: `${(recordingTime / MAX_RECORDING_TIME) * 100}%` }}
                />
              </>
            ) : (
              <div className="text-text-muted opacity-30">
                <Mic className="w-6 h-6" />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4">
            {!isRecording ? (
              <button
                onClick={startRecording}
                disabled={starting}
                {...trackProps(UiElement.SHARED_VOICE_RECORDER, { value: 'record', context: recorderContext })}
                className="py-2 px-4 bg-red-500 text-white min-h-11 rounded-xl text-sm font-semibold hover:bg-red-600 transition-all flex items-center gap-2 shadow"
              >
                <Mic className="w-3.5 h-3.5" /> {starting ? "Starting…" : "Start recording"}
              </button>
            ) : (
              <button
                onClick={stopRecording}
                {...trackProps(UiElement.SHARED_VOICE_RECORDER, { value: 'stop', context: recorderContext })}
                className="py-2 px-4 bg-accent text-bg min-h-11 rounded-xl text-sm font-semibold hover:opacity-90 transition-all flex items-center gap-2 shadow animate-pulse"
              >
                <Square className="w-3.5 h-3.5" /> Stop recording
              </button>
            )}
            <button
              onClick={onCancel}
              {...trackProps(UiElement.SHARED_VOICE_RECORDER, { value: 'cancel', context: recorderContext })}
              className="min-h-11 px-3 text-sm font-semibold text-text-secondary hover:text-text"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-4 w-full">
            <button
              onClick={togglePlayback}
              {...trackProps(UiElement.SHARED_VOICE_RECORDER, { value: isPlaying ? 'pause' : 'play', context: recorderContext })}
              aria-label={isPlaying ? "Pause preview" : "Play preview"}
              className="w-11 h-11 rounded-full bg-accent text-bg flex items-center justify-center shadow hover:bg-accent/90 shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-1" />}
            </button>
            
            <div className="flex-1 min-w-0 flex flex-col gap-1.5">
              <div className="flex flex-wrap justify-between items-center gap-2">
                <span className="text-xs font-bold text-text opacity-70">
                  Preview recording
                </span>
                <span className="text-[10px] font-mono text-text-muted">
                  {formatTime(playbackTime)} / {formatTime(recordingTime)}
                </span>
              </div>
              <div className="h-1.5 w-full bg-border rounded-full overflow-hidden">
                <div 
                  className="h-full bg-accent transition-all duration-100 ease-linear" 
                  style={{ width: `${recordingTime > 0 ? (playbackTime / recordingTime) * 100 : 0}%` }} 
                />
              </div>
            </div>

            <audio
              ref={audioRef}
              src={audioUrl!}
              onTimeUpdate={handleTimeUpdate}
              onEnded={handleEnded}
              className="hidden"
              controls={false}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <button
              onClick={handleSave}
              {...trackProps(UiElement.SHARED_VOICE_RECORDER, { value: 'save', context: recorderContext })}
              className="py-2 px-4 bg-accent text-bg min-h-11 rounded-xl text-sm font-semibold hover:bg-accent/90 transition-all flex items-center gap-2 shadow"
            >
              <Check className="w-3.5 h-3.5" /> Save
            </button>
            <button
              onClick={handleDiscard}
              {...trackProps(UiElement.SHARED_VOICE_RECORDER, { value: 'discard', context: recorderContext })}
              className="py-2 px-4 border border-border text-text hover:bg-surface-hover min-h-11 rounded-xl text-sm font-semibold transition-all flex items-center gap-2"
            >
              <Trash2 className="w-3.5 h-3.5" /> Discard
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
