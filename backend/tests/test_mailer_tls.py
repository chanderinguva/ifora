import smtplib
from email.message import EmailMessage
from unittest import TestCase
from unittest.mock import patch

from backend.app import mailer


class MailerTlsTests(TestCase):
    def test_rejects_plaintext_authentication_before_opening_a_connection(self):
        with (
            patch.object(mailer.settings, "SMTP_HOST", "127.0.0.1"),
            patch.object(mailer.settings, "SMTP_PORT", 0),
            patch.object(mailer.settings, "SMTP_USERNAME", "synthetic-mail-user"),
            patch.object(mailer.settings, "SMTP_PASSWORD", "synthetic-mail-password"),
            patch.object(mailer.settings, "SMTP_STARTTLS", False),
            patch.object(mailer.settings, "SMTP_IMPLICIT_TLS", False),
            patch.dict(mailer.overrides, {}, clear=True),
            self.assertRaisesRegex(smtplib.SMTPException, "SMTP authentication requires STARTTLS or implicit TLS"),
        ):
            mailer.send(EmailMessage())
