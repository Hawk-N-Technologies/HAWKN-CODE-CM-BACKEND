# P8: new location MILL = New Milling Out, one total for thick + thin husk.
# Written to match apps/stock/models.py.
# Verify with: python manage.py makemigrations --check --dry-run  -> "No changes detected"

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("stock", "0002_dailyreporttime"),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name="entry",
            name="hl_entry_location_valid",
        ),
        migrations.AlterField(
            model_name="entry",
            name="location",
            field=models.CharField(
                choices=[
                    ("YARD", "Yard"),
                    ("LOADING", "Husk Loading Area"),
                    ("MILL_THICK", "Thick Husk"),
                    ("MILL_THIN", "Thin Husk"),
                    ("MILL", "New Milling"),
                ],
                max_length=16,
            ),
        ),
        migrations.AddConstraint(
            model_name="entry",
            constraint=models.CheckConstraint(
                condition=models.Q(("location__in", ["YARD", "LOADING", "MILL_THICK", "MILL_THIN", "MILL"])),
                name="hl_entry_location_valid",
            ),
        ),
    ]
