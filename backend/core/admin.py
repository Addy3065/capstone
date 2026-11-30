from django.contrib import admin
from django.utils.html import format_html

from .models import (
    Device, DeviceCommand, EmergencyContact, Event, KnownPerson, LocationPoint, Profile, SavedPlace, SOSAlert,
    Telemetry, VisionResult, WifiCamera,
)


@admin.register(Profile)
class ProfileAdmin(admin.ModelAdmin):
    list_display = ["user", "full_name", "phone", "mode", "fall_detection", "updated_at"]
    list_filter = ["mode", "fall_detection"]
    search_fields = ["user__username", "full_name", "phone"]


@admin.register(EmergencyContact)
class ContactAdmin(admin.ModelAdmin):
    list_display = ["name", "phone", "relation", "user", "priority", "notify_sms"]
    search_fields = ["name", "phone", "user__username"]


class CommandInline(admin.TabularInline):
    model = DeviceCommand
    extra = 0
    fields = ["command", "payload", "status", "result", "created_at"]
    readonly_fields = ["created_at"]
    ordering = ["-created_at"]


@admin.register(Device)
class DeviceAdmin(admin.ModelAdmin):
    list_display = ["name", "device_id", "pairing_code", "owner", "online", "battery_percent", "distance_cm", "gps_fix", "last_seen"]
    list_filter = ["gps_fix", "is_charging"]
    search_fields = ["device_id", "name", "owner__username"]
    readonly_fields = ["api_key", "last_seen", "ip_address", "created_at"]
    inlines = [CommandInline]
    actions = ["unpair"]

    @admin.action(description="Unpair (glasses get a new pairing code)")
    def unpair(self, request, queryset):
        n = queryset.update(owner=None)
        for d in queryset:
            d.regenerate_pairing_code()
        self.message_user(request, f"Unpaired {n} device(s). The new code appears here within a few seconds.")

    @admin.display(boolean=True)
    def online(self, obj):
        return obj.is_online


@admin.register(Telemetry)
class TelemetryAdmin(admin.ModelAdmin):
    list_display = ["device", "created_at", "battery_percent", "battery_voltage", "distance_cm", "temperature_c"]
    list_filter = ["device"]
    date_hierarchy = "created_at"


@admin.register(LocationPoint)
class LocationAdmin(admin.ModelAdmin):
    list_display = ["user", "source", "latitude", "longitude", "accuracy", "created_at", "map"]
    list_filter = ["source"]
    date_hierarchy = "created_at"

    def map(self, obj):
        return format_html('<a href="{}" target="_blank">Open</a>', obj.maps_url)


@admin.register(Event)
class EventAdmin(admin.ModelAdmin):
    list_display = ["created_at", "user", "kind", "severity", "source", "message", "acknowledged"]
    list_filter = ["kind", "severity", "source", "acknowledged"]
    search_fields = ["message", "user__username"]
    date_hierarchy = "created_at"


@admin.register(VisionResult)
class VisionAdmin(admin.ModelAdmin):
    list_display = ["created_at", "user", "task", "source", "summary", "hazard", "latency_ms", "thumb"]
    list_filter = ["task", "source", "hazard"]
    search_fields = ["summary", "text"]

    def thumb(self, obj):
        if obj.image:
            return format_html('<img src="{}" style="height:48px;border-radius:4px">', obj.image.url)
        return "-"


@admin.register(SOSAlert)
class SOSAdmin(admin.ModelAdmin):
    list_display = ["created_at", "user", "trigger", "status", "latitude", "longitude", "tracking"]
    list_filter = ["status", "trigger"]
    readonly_fields = ["share_token", "notified", "created_at", "resolved_at"]

    def tracking(self, obj):
        return format_html('<a href="/track/{}/" target="_blank">Live map</a>', obj.share_token)


@admin.register(WifiCamera)
class CameraAdmin(admin.ModelAdmin):
    list_display = ["name", "kind", "user", "url", "is_default", "last_ok"]
    list_filter = ["kind"]
    readonly_fields = ["token", "last_ok", "last_error"]


@admin.register(KnownPerson)
class PersonAdmin(admin.ModelAdmin):
    list_display = ["name", "relation", "user", "samples", "created_at"]
    exclude = ["embeddings"]

    def samples(self, obj):
        return len(obj.embeddings)


@admin.register(SavedPlace)
class PlaceAdmin(admin.ModelAdmin):
    list_display = ["name", "kind", "user", "latitude", "longitude", "address"]
    list_filter = ["kind"]


@admin.register(DeviceCommand)
class CommandAdmin(admin.ModelAdmin):
    list_display = ["created_at", "device", "command", "status"]
    list_filter = ["status", "command"]
