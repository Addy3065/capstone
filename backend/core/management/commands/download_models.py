from django.core.management.base import BaseCommand

from core.vision import engine


class Command(BaseCommand):
    help = "Download and warm up YOLO detection, YOLO depth and EasyOCR models."

    def handle(self, *args, **opts):
        self.stdout.write("Loading models (first run downloads weights)...")
        engine.warmup()
        self.stdout.write(self.style.SUCCESS(f"Ready: {engine.status}"))
