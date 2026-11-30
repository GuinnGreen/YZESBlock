import { Cancelled, numeric } from "./core.js";
export class Media {
  constructor() {
    this.epoch = 0;
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
    this.video.id = "nknu-camera";
    this.video.setAttribute("aria-label", "AI 攝影機預覽");
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.canvas.height = 224;
    this.micEpoch = 0;
    this.micQueue = Promise.resolve();
    this.mic = false;
    this.audio = null;
  }
  cameraOn() {
    if (this.cameraRequest) return this.cameraRequest;
    this.opening = false;
    if (this.video.srcObject?.getVideoTracks().some(t => t.readyState === "live") && !this.video.paused)
      return Promise.resolve();
    const epoch = ++this.epoch;
    this.opening = true;
    const request = this.openCamera(epoch).finally(() => {
      if (this.cameraRequest === request) { this.cameraRequest = null; this.opening = false; }
    });
    this.cameraRequest = request;
    return request;
  }
  async openCamera(epoch) {
    let stream;
    try {
      if (globalThis.isSecureContext === false)
        throw Error("攝影機需要安全網址。請從本機開啟 http://127.0.0.1:4443，或使用 HTTPS；一般 HTTP 區網 IP 無法取得攝影機權限。");
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error("目前瀏覽器無法使用攝影機。請使用最新版 Chrome／Edge，並確認以本機網址或 HTTPS 開啟。");
      // Stop a dead/paused stream before requesting the Windows capture device again.
      this.cameraOff(false);
      stream = await navigator.mediaDevices.getUserMedia({
        // "ideal" never rejects a camera; it only avoids decoding HD frames for a 224px crop.
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30, max: 30 } },
        audio: false,
      });
      if (epoch !== this.epoch) throw new Cancelled();
      this.video.srcObject = stream;
      document.body.append(this.video);
      await this.video.play();
      if (epoch !== this.epoch) throw new Cancelled();
    } catch (error) {
      stream?.getTracks().forEach(t => t.stop());
      if (stream && this.video.srcObject === stream) {
        this.video.srcObject = null;
        this.video.remove();
      }
      if (epoch !== this.epoch || error instanceof Cancelled) throw new Cancelled();
      const advice = {
        NotAllowedError: "攝影機權限未允許。請在 Chrome 網站設定允許攝影機，並在 Windows 的相機隱私設定開啟桌面應用程式存取權；若由學校政策管理，請聯絡管理員。",
        NotFoundError: "找不到攝影機。請確認 USB 接線，並先用 Windows「相機」程式確認設備可用。",
        NotReadableError: "無法啟動攝影機。請先關閉 Windows 相機、Teams、其他視訊分頁或原版視訊偵測，再重新開啟；也請檢查 Windows 相機權限與驅動。",
        AbortError: "攝影機啟動中斷，請重新插接攝影機後再試。",
        OverconstrainedError: "攝影機設定不相容，請在 Chrome 相機設定選擇另一台可用設備。",
        SecurityError: "瀏覽器或管理政策禁止使用攝影機，請檢查網站與學校管理設定。",
      }[error.name];
      const failure = new Error(advice ? `${advice}（${error.name}）` : error.message, { cause: error });
      failure.cameraOpenFailed = true;
      throw failure;
    }
  }
  cameraOff(invalidate = true) {
    if (invalidate) {
      this.epoch++;
      this.cameraRequest = null;
      this.opening = false;
    }
    this.video.srcObject?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
    this.video.remove();
  }
  transparency(value) {
    this.video.style.opacity = String(1 - numeric(value, 0, 100) / 100);
  }
  frame(size = 224) {
    if (!this.video.srcObject || this.video.readyState < 2)
      throw Error("請先開啟攝影機");
    if (this.canvas.width !== size || this.canvas.height !== size) this.canvas.width = this.canvas.height = size;
    const w = this.video.videoWidth,
      h = this.video.videoHeight,
      s = Math.min(w, h);
    this.canvas
      .getContext("2d")
      .drawImage(this.video, (w - s) / 2, (h - s) / 2, s, s, 0, 0, size, size);
    return this.canvas;
  }
  enqueueMic(fn) {
    const result = this.micQueue.then(fn);
    this.micQueue = result.catch(() => {});
    return result;
  }
  microphoneOn(model) {
    if (model?.type !== "聲音") return Promise.reject(Error("請先載入聲音模型"));
    const token = ++this.micEpoch;
    return this.enqueueMic(async () => {
      if (token !== this.micEpoch) throw new Cancelled();
      if (this.audio === model && this.mic) return;
      await this.releaseMic();
      if (token !== this.micEpoch) throw new Cancelled();
      this.audio = model;
      try {
        await model.startAudio();
        if (token !== this.micEpoch) throw new Cancelled();
        this.mic = true;
      } catch (e) { await this.releaseMic(); throw e; }
    });
  }
  async releaseMic() {
    this.mic = false;
    const old = this.audio;
    if (old) { await old.stopAudio(); this.audio = null; }
  }
  microphoneOff() {
    this.micEpoch++;
    this.mic = false;
    return this.enqueueMic(() => this.releaseMic());
  }
  stop() {
    this.cameraOff();
    return this.microphoneOff();
  }
}
