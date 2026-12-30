# Copyright (c) 2026, CMID and Contributors
# See license.txt

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, flt, getdate, nowtime, today

from bandhu_app.bandhu_app.doctype.bandhu_settings.test_bandhu_settings import set_offered_genders
from bandhu_app.bandhu_app.page.cad_form import cad_form
from bandhu_app.bandhu_app.page.cad_form.cad_form import (
	cancel_visit,
	create_encounter,
	find_possible_duplicate,
	get_form_options,
	get_patient_card_html,
	get_session_status,
	get_today_queue,
	register_patient,
	search_patient,
)
from bandhu_app.bandhu_app.page.doctor_form.doctor_form import count_patients_with_doctor
from bandhu_app.baseline_test_fixtures import ensure_baseline_fixtures
from bandhu_app.patches.seed_quick_countries import execute as seed_quick_countries

EXTRA_TEST_RECORD_DEPENDENCIES = []
IGNORE_TEST_RECORD_DEPENDENCIES = []


class IntegrationTestCadForm(IntegrationTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()

		baseline = ensure_baseline_fixtures()
		cls.appointment_type = baseline["appointment_type"]
		cls.clinic = baseline["clinic"]
		cls.site = baseline["site"]
		cls.unit = baseline["unit"]
		cls.project = baseline["project"]
		cls.gender = "Male"

		cls.cad_practitioner = cls._make_practitioner("Test CAD Alpha", "Clinic Assistant cum Driver")
		cls.doctor_practitioner = cls._make_practitioner("Test Doctor For CAD", "Doctor")

		cls.cad_user = cls._make_user(
			"test.cad.alpha@bandhuapp.test", cls.cad_practitioner, ["Clinic Assistant cum Driver"]
		)
		cls.no_role_user = cls._make_user("test.cad.norole@bandhuapp.test", None, [])

		cls.session = cls._make_session(cls.cad_practitioner, cls.doctor_practitioner)
		cls.company = cls._make_company("Acme Textiles")

	@classmethod
	def _make_practitioner(cls, first_name, custom_role=None):
		doc = frappe.get_doc(
			{
				"doctype": "Healthcare Practitioner",
				"first_name": first_name,
				"status": "Active",
				"custom_role": custom_role,
			}
		).insert(ignore_permissions=True)
		return doc.name

	@classmethod
	def _make_user(cls, email, practitioner, roles):
		if frappe.db.exists("User", email):
			user = frappe.get_doc("User", email)
		else:
			user = frappe.get_doc(
				{
					"doctype": "User",
					"email": email,
					"first_name": email.split("@")[0],
					"send_welcome_email": 0,
				}
			).insert(ignore_permissions=True)

		if roles:
			user.add_roles(*roles)

		if practitioner:
			frappe.db.set_value("Healthcare Practitioner", practitioner, "user_id", email)

		return email

	@classmethod
	def _make_company(cls, company_name):
		if frappe.db.exists("Bandhu Company", company_name):
			return company_name
		return (
			frappe.get_doc({"doctype": "Bandhu Company", "company_name": company_name})
			.insert(ignore_permissions=True)
			.name
		)

	@classmethod
	def _make_session(cls, assigned_driver, assigned_doctor, status="In Progress"):
		doc = frappe.get_doc(
			{
				"doctype": "Bandhu Clinic Session",
				"date": today(),
				"clinic": cls.clinic,
				"site": cls.site,
				"unit": cls.unit,
				"project": cls.project,
				"assigned_driver": assigned_driver,
				"assigned_doctor": assigned_doctor,
				"status": status,
			}
		).insert(ignore_permissions=True)
		return doc.name

	def _make_patient(self, first_name):
		return frappe.get_doc(
			{
				"doctype": "Patient",
				"first_name": first_name,
				"sex": self.gender,
			}
		).insert(ignore_permissions=True)

	def test_search_patient_finds_by_bandhu_id(self):
		patient = self._make_patient("Test Search Patient")
		bandhu_id = frappe.db.get_value("Patient", patient.name, "custom_bandhu_id")
		self.assertTrue(bandhu_id)

		frappe.set_user(self.cad_user)
		try:
			results = search_patient(bandhu_id)
		finally:
			frappe.set_user("Administrator")

		self.assertIn(patient.name, [row["name"] for row in results["results"]])
		self.assertFalse(results["capped"])

	def test_register_patient_creates_patient_with_custom_fields(self):
		frappe.set_user(self.cad_user)
		try:
			patient_name = register_patient(
				full_name="Test Register Patient",
				dob="1990-05-15",
				sex=self.gender,
				mobile="9876543210",
				height_cm=170,
				weight_kg=68,
				native_country="India",
				native_state="Kerala",
				native_district="Ernakulam",
				company_name="Acme Textiles",
				abha_id="ABHA-TEST-001",
				session=self.session,
			)
		finally:
			frappe.set_user("Administrator")

		doc = frappe.get_doc("Patient", patient_name)
		self.assertEqual(doc.patient_name, "Test Register Patient")
		self.assertEqual(doc.sex, self.gender)
		self.assertEqual(str(doc.dob), "1990-05-15")
		self.assertEqual(doc.mobile, "9876543210")
		self.assertAlmostEqual(doc.custom_height_m, 1.70, places=2)
		self.assertEqual(doc.custom_weight_kg, 68)
		self.assertEqual(doc.custom_native_state, "Kerala")
		self.assertEqual(doc.custom_native_district, "Ernakulam")
		self.assertEqual(doc.custom_name_of_company, "Acme Textiles")
		self.assertEqual(doc.custom_abha_id, "ABHA-TEST-001")
		self.assertTrue(doc.custom_bandhu_id)

	def test_register_patient_estimates_dob_from_age_when_dob_unknown(self):
		frappe.set_user(self.cad_user)
		try:
			patient_name = register_patient(
				full_name="Test Age Only Patient",
				sex=self.gender,
				age=40,
				session=self.session,
			)
		finally:
			frappe.set_user("Administrator")

		doc = frappe.get_doc("Patient", patient_name)
		self.assertEqual(str(doc.dob), f"{getdate().year - 40}-01-01")

	def test_register_patient_prefers_explicit_dob_over_age(self):
		frappe.set_user(self.cad_user)
		try:
			patient_name = register_patient(
				full_name="Test Dob Wins Patient",
				dob="1990-05-15",
				sex=self.gender,
				age=40,
				session=self.session,
			)
		finally:
			frappe.set_user("Administrator")

		doc = frappe.get_doc("Patient", patient_name)
		self.assertEqual(str(doc.dob), "1990-05-15")

	def test_register_patient_rejects_missing_dob_and_age(self):
		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Test No Dob No Age Patient", sex=self.gender, session=self.session
				)
		finally:
			frappe.set_user("Administrator")

	def test_register_patient_rejects_implausible_age(self):
		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Test Implausible Age Patient", sex=self.gender, age=200, session=self.session
				)
		finally:
			frappe.set_user("Administrator")

	def test_register_patient_rejects_implausible_dob(self):
		tomorrow = add_days(today(), 1)
		over_the_age_limit = f"{getdate().year - 121}-12-31"
		frappe.set_user(self.cad_user)
		try:
			for dob in (tomorrow, over_the_age_limit):
				with self.subTest(dob=dob), self.assertRaises(frappe.ValidationError):
					register_patient(
						full_name="Test Implausible Dob Patient",
						sex=self.gender,
						dob=dob,
						age=40,
						session=self.session,
					)
		finally:
			frappe.set_user("Administrator")

	def test_register_patient_stores_country_and_specified_sector(self):
		frappe.set_user(self.cad_user)
		try:
			patient_name = register_patient(
				full_name="Test Country Sector Patient",
				dob="1990-05-15",
				sex=self.gender,
				native_country="Nepal",
				sector="Other",
				specify_sector="Street vendor",
				session=self.session,
			)
		finally:
			frappe.set_user("Administrator")

		doc = frappe.get_doc("Patient", patient_name)
		self.assertEqual(doc.custom_native_country, "Nepal")
		self.assertEqual(doc.custom_sector_of_employment, "Other")
		self.assertEqual(doc.custom_specify_employment_sector, "Street vendor")

	def test_register_patient_stores_a_country_outside_the_quick_taps(self):
		frappe.set_user(self.cad_user)
		try:
			patient_name = register_patient(
				full_name="Test Other Country Patient",
				dob="1990-05-15",
				sex=self.gender,
				specify_native_country="Bangladesh",
				session=self.session,
			)
		finally:
			frappe.set_user("Administrator")

		doc = frappe.get_doc("Patient", patient_name)
		self.assertFalse(doc.custom_native_country)
		self.assertEqual(doc.custom_specify_native_country, "Bangladesh")

	def test_register_patient_stores_a_state_of_the_chosen_country(self):
		with self.set_user(self.cad_user):
			patient_name = register_patient(
				full_name="Test Indian State Patient",
				dob="1990-05-15",
				sex=self.gender,
				native_country="India",
				native_state="Bihar",
				session=self.session,
			)

		self.assertEqual(frappe.db.get_value("Patient", patient_name, "custom_native_state"), "Bihar")

	def test_register_patient_rejects_a_state_of_another_country(self):
		with self.set_user(self.cad_user):
			self.assertRaisesRegex(
				frappe.ValidationError,
				"not a state of the chosen country",
				register_patient,
				full_name="Test Nepal Bihar Patient",
				dob="1990-05-15",
				sex=self.gender,
				native_country="Nepal",
				native_state="Bihar",
				session=self.session,
			)

	def test_register_patient_rejects_a_state_when_no_country_is_chosen(self):
		with self.set_user(self.cad_user):
			self.assertRaisesRegex(
				frappe.ValidationError,
				"not a state of the chosen country",
				register_patient,
				full_name="Test Unknown Country Bihar Patient",
				dob="1990-05-15",
				sex=self.gender,
				specify_native_country="Bangladesh",
				native_state="Bihar",
				session=self.session,
			)

	def test_register_patient_rejects_a_district_without_a_state(self):
		with self.set_user(self.cad_user):
			self.assertRaisesRegex(
				frappe.ValidationError,
				"native state before the district",
				register_patient,
				full_name="Test Nepal Patna Patient",
				dob="1990-05-15",
				sex=self.gender,
				native_country="Nepal",
				native_district="Patna",
				session=self.session,
			)

	def test_register_patient_rejects_negative_height(self):
		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Negative Height Patient",
					dob="1990-05-15",
					sex=self.gender,
					height_cm=-170,
					session=self.session,
				)
		finally:
			frappe.set_user("Administrator")

	def test_register_patient_rejects_negative_weight(self):
		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Negative Weight Patient",
					dob="1990-05-15",
					sex=self.gender,
					weight_kg=-68,
					session=self.session,
				)
		finally:
			frappe.set_user("Administrator")

	def test_register_patient_rejects_malformed_mobile(self):
		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Bad Mobile Patient",
					dob="1990-05-15",
					sex=self.gender,
					mobile="12345",
					session=self.session,
				)
		finally:
			frappe.set_user("Administrator")

	def test_get_form_options_returns_real_state_and_sector_masters(self):
		frappe.set_user(self.cad_user)
		try:
			options = get_form_options()
		finally:
			frappe.set_user("Administrator")

		self.assertIn("Kerala", options["other_states"])
		self.assertIn("Bihar", options["major_states"])
		self.assertNotIn("Kerala", options["major_states"])
		self.assertIn("Construction", options["major_sectors"])
		self.assertEqual(options["state_countries"]["Bihar"], "India")

	def test_get_form_options_returns_quick_countries_in_settings_order(self):
		self.set_quick_countries(["Nepal", "Bangladesh"])

		with self.set_user(self.cad_user):
			options = get_form_options()

		self.assertEqual(options["quick_countries"], ["Nepal", "Bangladesh"])

	def set_quick_countries(self, countries):
		settings = frappe.get_single("Bandhu Settings")
		settings.set("quick_countries", [{"country": country} for country in countries])
		settings.save()

	def saved_quick_countries(self):
		return [row.country for row in frappe.get_single("Bandhu Settings").quick_countries]

	def test_seed_quick_countries_fills_an_empty_list(self):
		self.set_quick_countries([])

		seed_quick_countries()

		self.assertEqual(self.saved_quick_countries(), ["India", "Nepal"])

	def test_seed_quick_countries_keeps_the_list_an_admin_set(self):
		self.set_quick_countries(["Bangladesh"])

		seed_quick_countries()

		self.assertEqual(self.saved_quick_countries(), ["Bangladesh"])

	def test_same_quick_country_twice_is_rejected(self):
		self.assertRaises(frappe.ValidationError, self.set_quick_countries, ["Nepal", "Nepal"])

	def test_get_form_options_returns_genders_in_settings_order(self):
		set_offered_genders(self, ["Female", "Male"])

		with self.set_user(self.cad_user):
			options = get_form_options()

		self.assertEqual(options["genders"], ["Female", "Male"])

	def test_register_patient_rejects_a_gender_not_offered(self):
		set_offered_genders(self, ["Female", "Male"])

		with self.set_user(self.cad_user):
			self.assertRaisesRegex(
				frappe.ValidationError,
				"not one of the genders offered",
				register_patient,
				full_name="Retired Gender Patient",
				dob="1990-05-15",
				sex="Other",
				session=self.session,
			)

	def test_register_patient_rejects_state_not_in_master(self):
		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.exceptions.LinkValidationError):
				register_patient(
					full_name="Bad State Patient",
					dob="1990-05-15",
					sex=self.gender,
					native_state="Not A Real State",
					session=self.session,
				)
		finally:
			frappe.set_user("Administrator")

	def test_create_encounter_sets_workflow_state_and_syncs_queue(self):
		patient = self._make_patient("Test Encounter Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
		finally:
			frappe.set_user("Administrator")

		encounter = frappe.get_doc("Patient Encounter", encounter_name)
		self.assertEqual(encounter.custom_workflow_state, "Waiting for Doctor")
		self.assertEqual(encounter.practitioner, self.doctor_practitioner)

		queue_row = frappe.db.get_value(
			"Patient Queue",
			{"encounter": encounter_name},
			["current_stage", "status"],
			as_dict=True,
		)
		self.assertEqual(queue_row.current_stage, "Waiting")
		self.assertEqual(queue_row.status, "Active")

	def test_create_encounter_carries_todays_height_and_weight_into_the_visit(self):
		patient = self._make_patient("Test Measured Patient")
		frappe.db.set_value(
			"Patient", patient.name, {"custom_height_m": 1.13, "custom_weight_kg": 62, "custom_bmi": "48.56"}
		)

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
		finally:
			frappe.set_user("Administrator")

		encounter = frappe.get_doc("Patient Encounter", encounter_name)
		self.assertEqual(encounter.custom_height, "113")
		self.assertEqual(flt(encounter.custom_weight), 62)
		self.assertEqual(encounter.custom_bmi, "48.56")

	def test_create_encounter_leaves_an_old_measurement_for_the_nurse(self):
		patient = self._make_patient("Test Returning Measured Patient")
		frappe.db.set_value(
			"Patient",
			patient.name,
			{"custom_height_m": 1.68, "custom_weight_kg": 62, "creation": add_days(today(), -30)},
			update_modified=False,
		)

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
		finally:
			frappe.set_user("Administrator")

		encounter = frappe.get_doc("Patient Encounter", encounter_name)
		self.assertFalse(encounter.custom_height)
		self.assertFalse(encounter.custom_weight)

	def test_create_encounter_rejects_session_not_yet_started(self):
		patient = self._make_patient("Test Not Started Patient")
		planned_session = self._make_session(
			self.cad_practitioner, self.doctor_practitioner, status="Planned"
		)

		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				create_encounter(patient.name, planned_session)
		finally:
			frappe.set_user("Administrator")

		self.assertFalse(frappe.db.exists("Patient Encounter", {"patient": patient.name}))

	def test_cancel_visit_ends_the_encounter_and_clears_the_queue_row(self):
		patient = self._make_patient("Test Walkout Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
			cancel_visit(encounter_name, self.session, reason="Left the queue")
		finally:
			frappe.set_user("Administrator")

		self.assertEqual(
			frappe.db.get_value("Patient Encounter", encounter_name, "custom_workflow_state"),
			"Cancelled",
		)

		queue_row = frappe.db.get_value(
			"Patient Queue",
			{"encounter": encounter_name},
			["current_stage", "status"],
			as_dict=True,
		)
		self.assertEqual(queue_row.current_stage, "Cancelled")
		self.assertEqual(queue_row.status, "Done")

	def test_cancel_visit_records_why_the_visit_ended(self):
		patient = self._make_patient("Test Called Away Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
			cancel_visit(encounter_name, self.session, reason="Supervisor called him back <b>now</b>")
		finally:
			frappe.set_user("Administrator")

		comment = frappe.db.get_value(
			"Comment",
			{"reference_doctype": "Patient Encounter", "reference_name": encounter_name},
			"content",
		)
		self.assertIn("Supervisor called him back", comment)
		self.assertNotIn("<b>", comment)
		self.assertIn("&lt;b&gt;now&lt;/b&gt;", comment)

	def test_cancelling_a_called_patient_frees_the_doctors_place(self):
		patient = self._make_patient("Test Called Then Left Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
			frappe.db.set_value(
				"Patient Encounter", encounter_name, "custom_called_at", frappe.utils.now_datetime()
			)
			cancel_visit(encounter_name, self.session, reason="Left before the doctor saw him")
		finally:
			frappe.set_user("Administrator")

		self.assertEqual(count_patients_with_doctor(self.session), 0)

	def test_a_visit_ended_outside_the_board_does_not_hold_the_doctors_place(self):
		patient = self._make_patient("Test Cancelled From Desk Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
		finally:
			frappe.set_user("Administrator")
		frappe.db.set_value(
			"Patient Encounter",
			encounter_name,
			{"custom_called_at": frappe.utils.now_datetime(), "custom_workflow_state": "Cancelled"},
		)

		self.assertEqual(count_patients_with_doctor(self.session), 0)

	def test_cancel_visit_needs_a_reason(self):
		patient = self._make_patient("Test No Reason Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
			with self.assertRaisesRegex(frappe.ValidationError, "Say why"):
				cancel_visit(encounter_name, self.session, reason="  ")
		finally:
			frappe.set_user("Administrator")

		self.assertEqual(
			frappe.db.get_value("Patient Encounter", encounter_name, "custom_workflow_state"),
			"Waiting for Doctor",
		)

	def test_cancel_visit_rejects_an_encounter_from_another_session(self):
		patient = self._make_patient("Test Cross Session Patient")
		other_session = self._make_session(self.cad_practitioner, self.doctor_practitioner)

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
			with self.assertRaises(frappe.ValidationError):
				cancel_visit(encounter_name, other_session, reason="Left the queue")
		finally:
			frappe.set_user("Administrator")

		self.assertEqual(
			frappe.db.get_value("Patient Encounter", encounter_name, "custom_workflow_state"),
			"Waiting for Doctor",
		)

	def test_cancel_visit_cannot_be_repeated(self):
		patient = self._make_patient("Test Double Cancel Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
			cancel_visit(encounter_name, self.session, reason="Left the queue")
			with self.assertRaises(frappe.ValidationError):
				cancel_visit(encounter_name, self.session, reason="Left the queue")
		finally:
			frappe.set_user("Administrator")

	# A patient who left and came back the same day must be registerable again; the cancelled
	# encounter used to satisfy create_encounter's "already registered" lookup and be handed back.
	def test_a_cancelled_visit_does_not_block_re_registration(self):
		patient = self._make_patient("Test Returning Patient")

		frappe.set_user(self.cad_user)
		try:
			first = create_encounter(patient.name, self.session)
			cancel_visit(first, self.session, reason="Left the queue")
			second = create_encounter(patient.name, self.session)
		finally:
			frappe.set_user("Administrator")

		self.assertNotEqual(first, second)
		self.assertEqual(
			frappe.db.get_value("Patient Encounter", second, "custom_workflow_state"),
			"Waiting for Doctor",
		)

	def test_get_today_queue_carries_the_encounter_for_each_row(self):
		patient = self._make_patient("Test Queue Encounter Patient")

		frappe.set_user(self.cad_user)
		try:
			encounter_name = create_encounter(patient.name, self.session)
			rows = get_today_queue(self.session)
		finally:
			frappe.set_user("Administrator")

		row = next(row for row in rows if row["patient"] == patient.name)
		self.assertEqual(row["encounter"], encounter_name)

	def test_get_patient_card_html_renders_for_cad_without_patient_permission(self):
		patient = self._make_patient("Test Card Patient")
		clinic_id = frappe.db.get_value("Patient", patient.name, "custom_bandhu_id")

		frappe.set_user(self.cad_user)
		try:
			self.assertFalse(frappe.has_permission("Patient", "print"))
			card_html = get_patient_card_html(patient.name)
		finally:
			frappe.set_user("Administrator")

		self.assertIn("bandhu-card", card_html)
		self.assertIn(clinic_id, card_html.replace(" ", ""))
		self.assertFalse(frappe.flags.ignore_print_permissions)

	def test_get_patient_card_html_rejects_unknown_patient(self):
		frappe.set_user(self.cad_user)
		try:
			self.assertRaises(frappe.DoesNotExistError, get_patient_card_html, "No Such Patient")
		finally:
			frappe.set_user("Administrator")

	def test_register_patient_refuses_a_call_with_no_session(self):
		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Znosession Patient", sex=self.gender, dob="1990-01-01", session=""
				)
		finally:
			frappe.set_user("Administrator")

		self.assertFalse(frappe.db.exists("Patient", {"patient_name": "Znosession Patient"}))

	def test_register_patient_rejects_a_cancelled_session(self):
		cancelled_session = self._make_session(
			self.cad_practitioner, self.doctor_practitioner, status="Cancelled"
		)

		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Cancelled Session Patient",
					dob="1990-01-01",
					sex=self.gender,
					session=cancelled_session,
				)
		finally:
			frappe.set_user("Administrator")

		self.assertFalse(frappe.db.exists("Patient", {"patient_name": "Cancelled Session Patient"}))

	def test_register_patient_rejects_a_session_that_has_not_started(self):
		planned_session = self._make_session(
			self.cad_practitioner, self.doctor_practitioner, status="Planned"
		)

		frappe.set_user(self.cad_user)
		try:
			with self.assertRaises(frappe.ValidationError):
				register_patient(
					full_name="Planned Session Patient",
					dob="1990-01-01",
					sex=self.gender,
					session=planned_session,
				)
		finally:
			frappe.set_user("Administrator")

		self.assertFalse(frappe.db.exists("Patient", {"patient_name": "Planned Session Patient"}))

	def test_search_patient_rejects_a_query_too_short_to_narrow_anything(self):
		frappe.set_user(self.cad_user)
		try:
			self.assertRaises(frappe.ValidationError, search_patient, "a")
		finally:
			frappe.set_user("Administrator")

	def test_search_patient_reports_when_the_list_was_cut_short(self):
		self._make_patient("Zsearchcap Oneofmany")
		self._make_patient("Zsearchcap Twoofmany")

		original_limit = cad_form.SEARCH_LIMIT
		cad_form.SEARCH_LIMIT = 1
		frappe.set_user(self.cad_user)
		try:
			results = search_patient("Zsearchcap")
		finally:
			frappe.set_user("Administrator")
			cad_form.SEARCH_LIMIT = original_limit

		self.assertEqual(len(results["results"]), 1)
		self.assertTrue(results["capped"])

	def test_search_results_carry_a_readable_age(self):
		patient = frappe.get_doc(
			{
				"doctype": "Patient",
				"first_name": "Zsearchage",
				"sex": self.gender,
				"dob": "1990-06-15",
			}
		).insert(ignore_permissions=True)

		frappe.set_user(self.cad_user)
		try:
			results = search_patient("Zsearchage")
		finally:
			frappe.set_user("Administrator")

		row = next(row for row in results["results"] if row["name"] == patient.name)
		self.assertTrue(row["age"].endswith("y"))

	def test_find_possible_duplicate_matches_on_mobile(self):
		frappe.set_user(self.cad_user)
		try:
			existing = register_patient(
				full_name="Zdupe Mobile Patient",
				sex=self.gender,
				dob="1990-01-01",
				mobile="9876500099",
				session=self.session,
			)
			match = find_possible_duplicate(
				full_name="Completely Different Name",
				dob="1975-03-02",
				mobile="9876500099",
			)
		finally:
			frappe.set_user("Administrator")

		self.assertEqual(match["name"], existing)

	def test_find_possible_duplicate_matches_on_name_and_date_of_birth(self):
		frappe.set_user(self.cad_user)
		try:
			existing = register_patient(
				full_name="Zdupe Namedob Patient",
				sex=self.gender,
				dob="1988-04-12",
				session=self.session,
			)
			match = find_possible_duplicate(full_name="Zdupe Namedob Patient", dob="1988-04-12")
		finally:
			frappe.set_user("Administrator")

		self.assertEqual(match["name"], existing)

	def test_find_possible_duplicate_matches_an_age_only_registration(self):
		frappe.set_user(self.cad_user)
		try:
			existing = register_patient(
				full_name="Zdupe Ageonly Patient",
				sex=self.gender,
				age=40,
				session=self.session,
			)
			match = find_possible_duplicate(full_name="Zdupe Ageonly Patient", age=40)
		finally:
			frappe.set_user("Administrator")

		self.assertEqual(match["name"], existing)

	def test_find_possible_duplicate_passes_a_genuinely_new_patient(self):
		frappe.set_user(self.cad_user)
		try:
			match = find_possible_duplicate(
				full_name="Znever Registered Patient",
				dob="1993-09-09",
				mobile="9876500098",
			)
		finally:
			frappe.set_user("Administrator")

		self.assertIsNone(match)

	def test_get_today_queue_carries_the_time_each_patient_joined(self):
		patient = self._make_patient("Test Queue Waited Patient")

		frappe.set_user(self.cad_user)
		try:
			create_encounter(patient.name, self.session)
			rows = get_today_queue(self.session)
		finally:
			frappe.set_user("Administrator")

		row = next(row for row in rows if row["patient"] == patient.name)
		self.assertTrue(row["queued_at"])

	def test_registration_refuses_a_session_whose_lsg_has_no_number(self):
		location = frappe.db.get_value("Site", self.site, "location")
		original = frappe.db.get_value("Bandhu Location", location, "lsg_numeric_code")
		frappe.db.set_value("Bandhu Location", location, "lsg_numeric_code", "")

		frappe.set_user(self.cad_user)
		try:
			self.assertRaises(
				frappe.ValidationError,
				register_patient,
				full_name="Zuncoded Lsg Patient",
				sex=self.gender,
				dob="1990-01-01",
				session=self.session,
			)
		finally:
			frappe.set_user("Administrator")
			frappe.db.set_value("Bandhu Location", location, "lsg_numeric_code", original)

	def test_register_patient_rejects_an_abha_already_in_use(self):
		frappe.set_user(self.cad_user)
		try:
			register_patient(
				full_name="Zabha First Patient",
				sex=self.gender,
				dob="1990-01-01",
				abha_id="12345678901234",
				session=self.session,
			)
			self.assertRaises(
				frappe.ValidationError,
				register_patient,
				full_name="Zabha Second Patient",
				sex=self.gender,
				dob="1985-02-02",
				abha_id="12345678901234",
				session=self.session,
			)
		finally:
			frappe.set_user("Administrator")

	def test_today_queue_keeps_a_session_after_the_patient_attends_a_later_one(self):
		patient = self._make_patient("Test Two Session Patient")
		later_session = self._make_session(self.cad_practitioner, self.doctor_practitioner)

		frappe.set_user(self.cad_user)
		try:
			create_encounter(patient.name, self.session)
			create_encounter(patient.name, later_session)
			first_session = get_today_queue(self.session)
		finally:
			frappe.set_user("Administrator")

		self.assertIn(patient.name, [row["patient"] for row in first_session])

	def test_unprivileged_user_is_blocked(self):
		patient = self._make_patient("Test Blocked Patient")

		frappe.set_user(self.no_role_user)
		try:
			self.assertRaises(frappe.PermissionError, get_session_status)
			self.assertRaises(frappe.PermissionError, search_patient, "x")
			self.assertRaises(
				frappe.PermissionError,
				register_patient,
				full_name="Blocked Patient",
				dob="1990-01-01",
				sex=self.gender,
				session=self.session,
			)
			self.assertRaises(frappe.PermissionError, create_encounter, patient.name, self.session)
			self.assertRaises(frappe.PermissionError, get_today_queue, self.session)
			self.assertRaises(frappe.PermissionError, get_patient_card_html, patient.name)
		finally:
			frappe.set_user("Administrator")

	def test_search_patient_is_recorded_in_the_access_log(self):
		patient = self._make_patient("Test Audited Search Patient")
		bandhu_id = frappe.db.get_value("Patient", patient.name, "custom_bandhu_id")

		frappe.set_user(self.cad_user)
		try:
			search_patient(bandhu_id)
		finally:
			frappe.set_user("Administrator")

		self.assertTrue(
			frappe.get_all(
				"Access Log",
				filters={
					"user": self.cad_user,
					"export_from": "Patient",
					"method": "CAD Patient Search",
					"filters": bandhu_id,
				},
				limit=1,
			)
		)

	def test_patient_card_render_is_recorded_against_the_patient(self):
		patient = self._make_patient("Test Audited Card Patient")

		frappe.set_user(self.cad_user)
		try:
			get_patient_card_html(patient.name)
		finally:
			frappe.set_user("Administrator")

		self.assertTrue(
			frappe.get_all(
				"Access Log",
				filters={
					"user": self.cad_user,
					"export_from": "Patient",
					"method": "CAD Patient Card",
					"reference_document": patient.name,
				},
				limit=1,
			)
		)

	def test_a_blocked_card_render_leaves_no_access_log_row(self):
		patient = self._make_patient("Test Unlogged Card Patient")

		frappe.set_user(self.no_role_user)
		try:
			self.assertRaises(frappe.PermissionError, get_patient_card_html, patient.name)
		finally:
			frappe.set_user("Administrator")

		self.assertFalse(frappe.get_all("Access Log", filters={"reference_document": patient.name}, limit=1))

	def test_duplicate_check_match_is_recorded_against_the_patient(self):
		frappe.set_user(self.cad_user)
		try:
			existing = register_patient(
				full_name="Zdupe Audited Patient",
				sex=self.gender,
				dob="1991-02-03",
				mobile="9876500097",
				session=self.session,
			)
			find_possible_duplicate(full_name="Someone Else Entirely", dob="1970-01-01", mobile="9876500097")
		finally:
			frappe.set_user("Administrator")

		self.assertTrue(
			frappe.get_all(
				"Access Log",
				filters={
					"user": self.cad_user,
					"export_from": "Patient",
					"method": "CAD Duplicate Check",
					"reference_document": existing,
				},
				limit=1,
			)
		)

	def test_duplicate_check_with_no_match_leaves_no_access_log_row(self):
		log_filters = {"user": self.cad_user, "method": "CAD Duplicate Check"}
		rows_before = len(frappe.get_all("Access Log", filters=log_filters, pluck="name"))

		frappe.set_user(self.cad_user)
		try:
			match = find_possible_duplicate(
				full_name="Znobody Audited Patient", dob="1966-06-06", mobile="9876500096"
			)
		finally:
			frappe.set_user("Administrator")

		self.assertIsNone(match)
		self.assertEqual(len(frappe.get_all("Access Log", filters=log_filters, pluck="name")), rows_before)

	def make_visit(self, patient, days_ago, workflow_state="Completed", follow_up_date=None):
		return frappe.get_doc(
			{
				"doctype": "Patient Encounter",
				"patient": patient,
				"practitioner": self.doctor_practitioner,
				"encounter_date": add_days(today(), -days_ago),
				"encounter_time": nowtime(),
				"appointment_type": self.appointment_type,
				"custom_clinic_session": self.session,
				"custom_workflow_state": workflow_state,
				"custom_follow_up_date": follow_up_date,
			}
		).insert(ignore_permissions=True)

	def search_row(self, patient):
		frappe.set_user(self.cad_user)
		try:
			results = search_patient(patient.patient_name)
		finally:
			frappe.set_user("Administrator")
		return next(row for row in results["results"] if row["name"] == patient.name)

	def test_search_shows_the_follow_up_date_from_the_last_visit(self):
		patient = self._make_patient(f"Zfollowup {frappe.generate_hash(length=6)}")
		self.make_visit(patient.name, 14, follow_up_date=today())

		self.assertEqual(str(self.search_row(patient)["follow_up_date"]), today())

	def test_a_later_visit_replaces_an_older_follow_up_date(self):
		patient = self._make_patient(f"Zfollowup {frappe.generate_hash(length=6)}")
		self.make_visit(patient.name, 20, follow_up_date=add_days(today(), -6))
		self.make_visit(patient.name, 5)

		self.assertIsNone(self.search_row(patient)["follow_up_date"])

	def test_a_cancelled_visit_does_not_hide_the_follow_up_date(self):
		patient = self._make_patient(f"Zfollowup {frappe.generate_hash(length=6)}")
		follow_up = add_days(today(), -1)
		self.make_visit(patient.name, 14, follow_up_date=follow_up)
		self.make_visit(patient.name, 0, workflow_state="Cancelled")

		self.assertEqual(str(self.search_row(patient)["follow_up_date"]), follow_up)

	def test_a_visit_still_open_does_not_hide_the_follow_up_date(self):
		patient = self._make_patient(f"Zfollowup {frappe.generate_hash(length=6)}")
		follow_up = add_days(today(), -2)
		self.make_visit(patient.name, 14, follow_up_date=follow_up)
		self.make_visit(patient.name, 3, workflow_state="Waiting for Doctor")

		self.assertEqual(str(self.search_row(patient)["follow_up_date"]), follow_up)
