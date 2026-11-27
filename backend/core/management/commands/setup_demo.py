import os

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from rest_framework.authtoken.models import Token


class Command(BaseCommand):
    help = "Create an admin user and a demo user with an emergency contact."

    def handle(self, *args, **opts):
        User = get_user_model()
        if not User.objects.filter(username="admin").exists():
            pw = os.environ.get("ADMIN_PASSWORD", "admin123")
            User.objects.create_superuser("admin", "admin@example.com", pw)
            self.stdout.write("Admin created  -> admin / " + ("(ADMIN_PASSWORD)" if "ADMIN_PASSWORD" in os.environ else pw))
        demo, created = User.objects.get_or_create(username="demo")
        if created:
            demo.set_password("demo123")
            demo.save()
            demo.profile.full_name = "Demo User"
            demo.profile.save()
            demo.contacts.create(name="Family", phone="+910000000000", relation="Family")
        Token.objects.get_or_create(user=demo)
        self.stdout.write(self.style.SUCCESS("Demo user     -> demo / demo123"))
