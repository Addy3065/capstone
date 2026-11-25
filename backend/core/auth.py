from django.contrib.auth.models import AnonymousUser
from rest_framework import authentication, exceptions, permissions

from .models import Device


class DeviceKeyAuthentication(authentication.BaseAuthentication):
    header = "HTTP_X_DEVICE_KEY"

    def authenticate(self, request):
        key = request.META.get(self.header)
        if not key:
            return None
        try:
            device = Device.objects.select_related("owner", "owner__profile").get(api_key=key)
        except Device.DoesNotExist:
            raise exceptions.AuthenticationFailed("Invalid device key.")
        return (device.owner or AnonymousUser(), device)

    def authenticate_header(self, request):
        return "X-Device-Key"


class IsDevice(permissions.BasePermission):
    def has_permission(self, request, view):
        return isinstance(request.auth, Device)
