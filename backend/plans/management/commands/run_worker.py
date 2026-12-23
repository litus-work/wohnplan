import signal
import time

from django.core.management.base import BaseCommand

from plans import jobs


class Command(BaseCommand):
    help = "Process queued floor plan analyses (run one or more of these next to the web server)."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true", help="process at most one job and exit")
        parser.add_argument("--interval", type=float, default=2.0)

    def handle(self, *args, once=False, interval=2.0, **opts):
        stop = False

        def _stop(*_):
            nonlocal stop
            stop = True

        signal.signal(signal.SIGTERM, _stop)
        signal.signal(signal.SIGINT, _stop)
        last_sweep = 0.0
        while not stop:
            if time.monotonic() - last_sweep > 60:
                jobs.requeue_stale()
                last_sweep = time.monotonic()
            job = jobs.claim()
            if job:
                self.stdout.write(f"job {job.id} …")
                job = jobs.run(job)
                self.stdout.write(f"job {job.id} {job.status} {job.error}")
            if once:
                return
            if not job:
                time.sleep(interval)
