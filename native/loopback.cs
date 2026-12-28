using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

// Writes whatever the default output device is playing to stdout as 48 kHz mono float32. Exits when stdin closes.
static class Loopback {
  const int Loop = 0x00020000, Convert = unchecked((int)0x80000000), GoodSrc = 0x08000000, Silent = 2, Rate = 48000;

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumerator {
    void EnumAudioEndpoints(int flow, int mask, out IntPtr list);
    void GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDevice {
    void Activate(ref Guid iid, int context, IntPtr options, [MarshalAs(UnmanagedType.IUnknown)] out object made);
    void OpenPropertyStore(int access, out IntPtr store);
    void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  }
  [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IClient {
    void Initialize(int mode, int flags, long buffer, long period, ref Format format, IntPtr session);
    void GetBufferSize(out int frames);
    void GetStreamLatency(out long latency);
    void GetCurrentPadding(out int frames);
    void IsFormatSupported(int mode, ref Format format, IntPtr closest);
    void GetMixFormat(out IntPtr format);
    void GetDevicePeriod(out long normal, out long least);
    void Start();
    void Stop();
    void Reset();
    void SetEventHandle(IntPtr handle);
    void GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
  }
  [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ICapture {
    void GetBuffer(out IntPtr data, out int frames, out int flags, out long at, out long clock);
    void ReleaseBuffer(int frames);
    void GetNextPacketSize(out int frames);
  }
  [StructLayout(LayoutKind.Sequential, Pack = 1)]
  struct Format { public short Tag, Channels; public int Rate, Bytes; public short Align, Bits, Extra; }

  static IDevice Current(IEnumerator all, out string id) {
    IDevice device;
    all.GetDefaultAudioEndpoint(0, 1, out device);
    device.GetId(out id);
    return device;
  }

  static void Capture(IEnumerator all, Stream sink, Action opened) {
    string id, latest;
    object made, service;
    IDevice device = Current(all, out id);
    Guid clientId = typeof(IClient).GUID, captureId = typeof(ICapture).GUID;
    device.Activate(ref clientId, 23, IntPtr.Zero, out made);
    var client = (IClient)made;
    var format = new Format { Tag = 3, Channels = 2, Rate = Rate, Bytes = Rate * 8, Align = 8, Bits = 32 };
    client.Initialize(0, Loop | Convert | GoodSrc, 2000000, 0, ref format, IntPtr.Zero);
    client.GetService(ref captureId, out service);
    var capture = (ICapture)service;
    client.Start();
    opened();
    try {
      for (int turn = 1; ; turn++) {
        int frames, flags;
        capture.GetNextPacketSize(out frames);
        while (frames > 0) {
          IntPtr data; long at, clock;
          capture.GetBuffer(out data, out frames, out flags, out at, out clock);
          var stereo = new float[frames * 2];
          if ((flags & Silent) == 0) Marshal.Copy(data, stereo, 0, stereo.Length);
          capture.ReleaseBuffer(frames);
          var mono = new float[frames];
          for (int i = 0; i < frames; i++) mono[i] = (stereo[i * 2] + stereo[i * 2 + 1]) * .5f;
          var bytes = new byte[frames * 4];
          Buffer.BlockCopy(mono, 0, bytes, 0, bytes.Length);
          sink.Write(bytes, 0, bytes.Length);
          sink.Flush();
          capture.GetNextPacketSize(out frames);
        }
        Thread.Sleep(5);
        if (turn % 100 == 0) { Marshal.ReleaseComObject(Current(all, out latest)); if (latest != id) return; }
      }
    } finally {
      Marshal.ReleaseComObject(capture);
      Marshal.ReleaseComObject(client);
      Marshal.ReleaseComObject(device);
    }
  }

  [MTAThread]
  static int Main() {
    var watch = new Thread(() => { var input = Console.OpenStandardInput(); var b = new byte[64]; while (input.Read(b, 0, 64) > 0) { } Environment.Exit(0); });
    watch.IsBackground = true;
    watch.Start();
    var sink = Console.OpenStandardOutput();
    var all = (IEnumerator)new Enumerator();
    bool ready = false;
    // One silent sample tells the server that capture works, even before any music plays.
    Action opened = () => { if (!ready) { ready = true; sink.Write(new byte[4], 0, 4); sink.Flush(); } };
    for (int failures = 0; ;) {
      try { Capture(all, sink, () => { opened(); failures = 0; }); }
      catch (IOException) { return 0; }
      catch (Exception e) {
        // Unplugging headphones lands here for a moment while Windows picks another output.
        if (!ready || ++failures > 40) { Console.Error.WriteLine(e.Message); return 1; }
        Thread.Sleep(250);
      }
    }
  }
}
