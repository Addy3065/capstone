import os
import sys
import threading

from django.apps import AppConfig


class CoreConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "core"
    verbose_name = "Vision Assist"

    def ready(self):
        from django.conf import settings

        from . import signals  # noqa: F401

        runserver = "runserver" in sys.argv and (os.environ.get("RUN_MAIN") == "true" or "--noreload" in sys.argv)
        if settings.VISION["WARMUP"] and (runserver or "gunicorn" in sys.argv[0] or "waitress" in sys.argv[0]):
            from .vision import engine
            from .walk import walker

            def warm():
                walker.warmup()
                engine.warmup()

            threading.Thread(target=warm, daemon=True).start()
