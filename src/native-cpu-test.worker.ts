self.onmessage = (event: MessageEvent<{ duty: number; deadline: number }>) => {
  const { duty, deadline } = event.data;
  if (!Number.isFinite(duty) || duty < 10 || duty > 100 || !Number.isFinite(deadline)) return;
  const end = performance.now() + Math.min(30_000, Math.max(0, deadline - Date.now()));
  const pulse = () => {
    const start = performance.now();
    const busyUntil = duty === 100 ? end : Math.min(start + duty, end);
    while (performance.now() < busyUntil) {
      // The page can terminate this worker even while it is busy.
    }
    if (performance.now() < end) setTimeout(pulse, Math.max(0, start + 100 - performance.now()));
  };
  pulse();
};
