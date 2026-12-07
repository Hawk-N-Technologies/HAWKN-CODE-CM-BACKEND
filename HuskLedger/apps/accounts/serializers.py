from rest_framework import serializers


class LoginSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150, trim_whitespace=True)
    password = serializers.CharField(max_length=128, trim_whitespace=False)


def user_payload(user) -> dict:
    return {
        "id": user.pk,
        "username": user.username,
        "display_name": user.get_full_name() or user.username,
        "role": user.role,
    }
