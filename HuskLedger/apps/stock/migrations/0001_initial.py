# Written to match apps/stock/models.py.
# Verify with: python manage.py makemigrations --check --dry-run  -> "No changes detected"

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='AuditLog',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('entry_id', models.PositiveBigIntegerField(db_index=True)),
                ('action', models.CharField(choices=[('CREATE', 'Created'), ('UPDATE', 'Updated'), ('DELETE', 'Deleted')], max_length=8)),
                ('before', models.JSONField(blank=True, null=True)),
                ('after', models.JSONField(blank=True, null=True)),
                ('at', models.DateTimeField(auto_now_add=True)),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'db_table': 'hl_audit_log',
                'ordering': ['-at', '-id'],
            },
        ),
        migrations.CreateModel(
            name='Entry',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('date', models.DateField()),
                ('location', models.CharField(choices=[('YARD', 'Yard'), ('LOADING', 'Loading Point'), ('MILL_THICK', 'Thick Husk'), ('MILL_THIN', 'Thin Husk')], max_length=16)),
                ('kind', models.CharField(choices=[('IN', 'In'), ('OUT', 'Out')], max_length=8)),
                ('bags', models.PositiveIntegerField(default=0)),
                ('kg', models.DecimalField(decimal_places=2, max_digits=12)),
                ('loose_qtl', models.DecimalField(blank=True, decimal_places=2, max_digits=8, null=True)),
                ('batch_no', models.CharField(blank=True, max_length=32)),
                ('note', models.CharField(blank=True, max_length=200)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('created_by', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL)),
                ('updated_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'verbose_name_plural': 'entries',
                'db_table': 'hl_entry',
                'ordering': ['date', 'id'],
                'indexes': [models.Index(fields=['location', 'date'], name='hl_entry_loc_date')],
                'constraints': [
                    models.CheckConstraint(condition=models.Q(('kg__gt', 0)), name='hl_entry_kg_positive'),
                    models.CheckConstraint(condition=models.Q(('location__in', ['YARD', 'LOADING', 'MILL_THICK', 'MILL_THIN'])), name='hl_entry_location_valid'),
                    models.CheckConstraint(condition=models.Q(('kind__in', ['IN', 'OUT'])), name='hl_entry_kind_valid'),
                ],
            },
        ),
    ]
