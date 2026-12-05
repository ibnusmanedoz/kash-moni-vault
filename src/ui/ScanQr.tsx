import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Screen } from './components';

/** Decodes a QR code from pixels (jsQR: pure JS, no network). */
function decode(img: CanvasImageSource, w: number, h: number, canvas: HTMLCanvasElement): string | null {
  const scale = Math.min(1, 1024 / Math.max(w, h));
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}

export function ScanQr(props: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(document.createElement('canvas'));
  const [camError, setCamError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const done = useRef(false);

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('No camera support here');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        timer = setInterval(() => {
          if (done.current || v.readyState < 2 || !v.videoWidth) return;
          const text = decode(v, v.videoWidth, v.videoHeight, canvas.current);
          if (text) {
            done.current = true;
            props.onResult(text);
          }
        }, 250);
      } catch (e: any) {
        const name = e?.name ?? '';
        setCamError(
          name === 'NotAllowedError'
            ? 'Camera permission was refused.'
            : name === 'NotFoundError'
              ? 'No camera found on this device.'
              : 'The camera could not be started.',
        );
      }
    })();
    return () => {
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop()); // camera light goes off when leaving
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fromFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    try {
      const bmp = await createImageBitmap(file);
      const text = decode(bmp, bmp.width, bmp.height, canvas.current);
      bmp.close();
      if (!text) return setFileError('No QR code found in that picture. Try a sharper or closer image.');
      done.current = true;
      props.onResult(text);
    } catch {
      setFileError('That file could not be read as an image.');
    }
  };

  return (
    <Screen title="Scan QR code" onBack={props.onClose}>
      {!camError ? (
        <div className="scan-box">
          <video ref={video} playsInline muted />
          <div className="scan-frame" />
        </div>
      ) : (
        <div className="warn">
          {camError}
          {__PLATFORM__ === 'extension' && (
            <>
              {' '}Chrome cannot show the camera prompt inside the small popup. Open the wallet in a full tab and scan there.
              <button
                className="secondary"
                style={{ marginTop: 8 }}
                onClick={() => chrome.tabs.create({ url: chrome.runtime.getURL('index.html') })}
              >
                Open wallet in a tab
              </button>
            </>
          )}
          {__PLATFORM__ === 'android' && ' Allow camera access for KASH MONI VAULT in Android Settings > Apps, or pick a picture below.'}
        </div>
      )}
      <p className="small muted center">Point the camera at the receiver's QR code. It fills in the address (and amount or memo, if the code has them).</p>
      <label className="secondary file-btn">
        Pick a picture or screenshot of a QR code
        <input type="file" accept="image/*" onChange={(e) => fromFile(e.target.files?.[0])} hidden />
      </label>
      {fileError && <div className="error">{fileError}</div>}
    </Screen>
  );
}
