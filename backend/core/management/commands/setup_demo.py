from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from rest_framework.authtoken.models import Token


class Command(BaseCommand):
    help = "Create an admin user and a demo user with an emergency contact."

    def handle(self, *args, **opts):
        User = get_user_model()
        if not User.objects.filter(username="admin").exists():
            User.objects.create_superuser("admin", "admin@example.com", "admin123")
            self.stdout.write("Admin created  -> admin / admin123")
        demo, created = User.objects.get_or_create(username="demo")
        if created:
            demo.set_password("demo123")
            demo.save()
            demo.profile.full_name = "Demo User"
            demo.profile.save()
            demo.contacts.create(name="Family", phone="+910000000000", relation="Family")
        Token.objects.get_or_create(user=demo)
        self.stdout.write(self.style.SUCCESS("Demo user     -> demo / demo123"))
