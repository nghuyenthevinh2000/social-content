import { IonIcon, IonSpinner } from '@ionic/react';
import { downloadOutline, pauseOutline, playOutline, volumeHighOutline, volumeMuteOutline } from 'ionicons/icons';
import { useCallback, useEffect, useRef, useState } from 'react';

import { drawEffectsOnCanvas, type EditPlan } from '../videoClientRender';

type FlashPreviewPlayerProps = {
  srcUrl: string;
  plan: EditPlan;
  templateKey?: string | null;
  loading?: boolean;
  statusText?: string | null;
  downloading?: boolean;
  onDownload?: () => void;
  onMetadata?: (meta: { width: number; height: number; duration: number }) => void;
};

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function FlashPreviewPlayer({
  srcUrl,
  plan,
  templateKey,
  loading = false,
  statusText,
  downloading = false,
  onDownload,
  onMetadata,
}: FlashPreviewPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const planRef = useRef<EditPlan>(plan);
  planRef.current = plan;
  const prevTemplateKeyRef = useRef<string | null | undefined>(templateKey);

  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);

  const outW = plan.width || 720;
  const outH = plan.height || 1280;

  const drawFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const activePlan = planRef.current;
    const w = activePlan.width || 720;
    const h = activePlan.height || 1280;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    drawEffectsOnCanvas(
      ctx,
      video,
      video.videoWidth || w,
      video.videoHeight || h,
      w,
      h,
      video.currentTime,
      activePlan.effects || [],
    );
  }, []);

  // Re-render current frame immediately whenever template/plan changes, even while paused.
  useEffect(() => {
    drawFrame();
  }, [plan, drawFrame]);

  const safePlay = useCallback((video: HTMLVideoElement, unmute: boolean) => {
    video.muted = !unmute;
    setMuted(video.muted);
    const res = video.play();
    if (res && typeof res.catch === 'function') {
      void res.catch(() => {
        if (unmute) {
          video.muted = true;
          setMuted(true);
          const mutedRes = video.play();
          if (mutedRes && typeof mutedRes.catch === 'function') void mutedRes.catch(() => {});
        }
      });
    }
  }, []);

  // Restart & play from frame 0 whenever the user switches to a different edit template.
  useEffect(() => {
    if (prevTemplateKeyRef.current === templateKey) return;
    prevTemplateKeyRef.current = templateKey;
    const video = videoRef.current;
    if (!video || !templateKey || loading) return;
    video.currentTime = 0.001;
    setCurrentTime(0);
    safePlay(video, true);
    drawFrame();
  }, [templateKey, loading, drawFrame, safePlay]);

  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) {
        setCurrentTime(video.currentTime);
        drawFrame();
        if (!video.paused && !video.ended) {
          rafId = requestAnimationFrame(tick);
        }
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [playing, drawFrame]);

  const togglePlay = () => {
    if (loading) return;
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      safePlay(video, true);
    } else {
      video.pause();
    }
  };

  return (
    <div className="flash-preview-player" data-testid="flash-live-preview">
      <video
        ref={videoRef}
        src={srcUrl}
        playsInline
        loop
        preload="auto"
        className="flash-preview-hidden-video"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
          setDuration(dur);
          onMetadata?.({
            width: v.videoWidth || 720,
            height: v.videoHeight || 1280,
            duration: Number(dur.toFixed(2)),
          });
          if (v.currentTime === 0) {
            v.currentTime = 0.001;
          }
        }}
        onLoadedData={drawFrame}
        onCanPlay={drawFrame}
        onSeeked={() => {
          if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
          drawFrame();
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          drawFrame();
        }}
        onEnded={() => {
          setPlaying(false);
          drawFrame();
        }}
      />
      <div className="flash-preview-stage">
        <canvas
          ref={canvasRef}
          width={outW}
          height={outH}
          className="video-player flash-preview-canvas"
          onClick={togglePlay}
        />
        {loading && (
          <div className="flash-preview-spinner-overlay" data-testid="flash-preview-spinner" aria-busy="true">
            <IonSpinner name="crescent" />
            {statusText && (
              <p className="flash-preview-spinner-text" data-testid="flash-transcribe-status">
                {statusText}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="flash-preview-controls">
        <button
          type="button"
          className="media-action-btn icon-action-btn"
          aria-label={playing ? 'Pause' : 'Play'}
          disabled={loading}
          onClick={togglePlay}
        >
          <IonIcon icon={playing ? pauseOutline : playOutline} aria-hidden="true" />
        </button>
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.05}
          value={Math.min(currentTime, duration || 1)}
          aria-label="Seek preview"
          className="flash-preview-scrubber"
          disabled={loading}
          onChange={(e) => {
            const t = Number(e.target.value);
            setCurrentTime(t);
            if (videoRef.current) videoRef.current.currentTime = t;
          }}
        />
        <button
          type="button"
          className="media-action-btn icon-action-btn"
          aria-label={muted ? 'Unmute' : 'Mute'}
          onClick={() => {
            const v = videoRef.current;
            if (!v) return;
            v.muted = !v.muted;
            setMuted(v.muted);
          }}
        >
          <IonIcon icon={muted ? volumeMuteOutline : volumeHighOutline} aria-hidden="true" />
        </button>
        <span className="flash-preview-time">
          {fmtTime(currentTime)} / {fmtTime(duration)}
        </span>
        {onDownload && (
          <button
            type="button"
            className="media-action-btn icon-action-btn"
            data-testid="flash-download-btn"
            aria-label="Download edited video"
            title="Download edited video"
            disabled={loading || downloading}
            onClick={onDownload}
          >
            {downloading ? <IonSpinner name="crescent" /> : <IonIcon icon={downloadOutline} aria-hidden="true" />}
          </button>
        )}
      </div>
    </div>
  );
}
