from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from rest_framework import serializers

from .models import (
    Device, DeviceCommand, EmergencyContact, Event, KnownPerson, LocationPoint, Profile, SavedPlace, SOSAlert,
    Telemetry, VisionResult, WifiCamera,
)

User = get_user_model()


class ProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = Profile
        exclude = ["id", "user", "created_at", "updated_at", "care_token"]


class UserSerializer(serializers.ModelSerializer):
    profile = ProfileSerializer()

    class Meta:
        model = User
        fields = ["id", "username", "email", "profile"]
        read_only_fields = ["id", "username"]

    def update(self, instance, validated_data):
        profile_data = validated_data.pop("profile", {})
        instance.email = validated_data.get("email", instance.email)
        instance.save()
        for key, value in profile_data.items():
            setattr(instance.profile, key, value)
        instance.profile.save()
        return instance


class RegisterSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True, min_length=6)
    email = serializers.EmailField(required=False, allow_blank=True)
    full_name = serializers.CharField(required=False, allow_blank=True)
    phone = serializers.CharField(required=False, allow_blank=True)

    def validate_username(self, value):
        if User.objects.filter(username__iexact=value).exists():
            raise serializers.ValidationError("Username already taken.")
        return value

    def validate_password(self, value):
        validate_password(value)
        return value

    def create(self, data):
        user = User.objects.create_user(data["username"], data.get("email", ""), data["password"])
        Profile.objects.update_or_create(
            user=user, defaults={"full_name": data.get("full_name", ""), "phone": data.get("phone", "")}
        )
        return user


class ContactSerializer(serializers.ModelSerializer):
    class Meta:
        model = EmergencyContact
        exclude = ["user"]


class CameraSerializer(serializers.ModelSerializer):
    snapshot_url = serializers.SerializerMethodField()

    class Meta:
        model = WifiCamera
        exclude = ["user"]
        read_only_fields = ["token", "last_ok", "last_error"]

    def get_snapshot_url(self, obj):
        from .cameras import snapshot_url
        return snapshot_url(obj)


class PersonSerializer(serializers.ModelSerializer):
    samples = serializers.SerializerMethodField()

    class Meta:
        model = KnownPerson
        exclude = ["user", "embeddings"]
        read_only_fields = ["photo"]

    def get_samples(self, obj):
        return len(obj.embeddings)


class PlaceSerializer(serializers.ModelSerializer):
    class Meta:
        model = SavedPlace
        exclude = ["user"]


class TelemetrySerializer(serializers.ModelSerializer):
    class Meta:
        model = Telemetry
        exclude = ["device"]


class DeviceSerializer(serializers.ModelSerializer):
    is_online = serializers.BooleanField(read_only=True)
    latest = serializers.SerializerMethodField()

    class Meta:
        model = Device
        exclude = ["api_key", "owner", "pairing_code"]
        read_only_fields = [f.name for f in Device._meta.fields if f.name != "name"]

    def get_latest(self, obj):
        t = obj.telemetry.first()
        return TelemetrySerializer(t).data if t else None


class CommandSerializer(serializers.ModelSerializer):
    class Meta:
        model = DeviceCommand
        fields = ["id", "command", "payload", "status", "result", "created_at", "updated_at"]
        read_only_fields = ["status", "result"]


class LocationSerializer(serializers.ModelSerializer):
    maps_url = serializers.CharField(read_only=True)

    class Meta:
        model = LocationPoint
        exclude = ["user"]
        read_only_fields = ["device", "created_at"]


class EventSerializer(serializers.ModelSerializer):
    kind_display = serializers.CharField(source="get_kind_display", read_only=True)

    class Meta:
        model = Event
        exclude = ["user"]
        read_only_fields = ["device", "acknowledged", "created_at", "updated_at"]


class VisionSerializer(serializers.ModelSerializer):
    class Meta:
        model = VisionResult
        exclude = ["user"]


class SOSSerializer(serializers.ModelSerializer):
    maps_url = serializers.CharField(read_only=True)
    trigger_display = serializers.CharField(source="get_trigger_display", read_only=True)
    track_url = serializers.SerializerMethodField()

    class Meta:
        model = SOSAlert
        exclude = ["user"]
        read_only_fields = ["status", "share_token", "notified", "resolved_at", "device"]

    def get_track_url(self, obj):
        from .services import public_url
        return public_url(self.context.get("request"), f"/track/{obj.share_token}/")


class DeviceRegisterSerializer(serializers.Serializer):
    device_id = serializers.CharField(max_length=64)
    name = serializers.CharField(max_length=80, required=False)
    firmware = serializers.CharField(max_length=40, required=False, allow_blank=True)
    capabilities = serializers.DictField(required=False)


class DeviceEventSerializer(serializers.Serializer):
    TYPES = ["sos", "fall", "button", "obstacle", "sos_cancel", "info"]
    type = serializers.ChoiceField(choices=TYPES)
    message = serializers.CharField(required=False, allow_blank=True)
    button = serializers.CharField(required=False, allow_blank=True)
    data = serializers.DictField(required=False)
