/* global bandhu */

const SESSION_UI_ASSET = "/assets/bandhu_app/js/session_ui.js";

let cadSession = null;
let cadPage = null;
let formOptions = { major_states: [], other_states: [], major_sectors: [] };
let log_book_save_pending = false;
let log_book_menu_item = null;
let company_control = null;

const MAX_PLAUSIBLE_AGE = 120;

const LOG_BOOK_OPEN_STATUSES = ["Planned", "In Progress"];

const MIN_SEARCH_LENGTH = 2;

const NAME_FIELD = {
	name: "full_name",
	label: __("Full Name"),
	type: "text",
	wide: true,
	required: true,
};

const AGE_AND_DOB_FIELDS = [
	{ name: "dob", label: __("Date of Birth"), type: "date" },
	{
		name: "age",
		label: __("Age (Years)"),
		type: "number",
		attrs: 'min="0" max="' + MAX_PLAUSIBLE_AGE + '" step="1" inputmode="numeric"',
	},
];

const MEASUREMENT_FIELDS = [
	{
		name: "height_cm",
		label: __("Height (cm)"),
		type: "number",
		attrs: 'min="0" step="0.1" inputmode="decimal"',
	},
	{
		name: "weight_kg",
		label: __("Weight (kg)"),
		type: "number",
		attrs: 'min="0" step="0.1" inputmode="decimal"',
	},
];

const CONTACT_FIELDS = [
	{
		name: "mobile",
		label: __("Mobile Number"),
		type: "tel",
		attrs: 'inputmode="numeric" maxlength="10"',
	},
	{ name: "abha_id", label: __("ABHA ID"), type: "text", wide: true },
];

async function loadDashboard(page) {
	const froze = bandhu.session_ui.freeze();
	let statusResult;
	try {
		statusResult = await frappe.call({
			method: "bandhu_app.bandhu_app.page.cad_form.cad_form.get_session_status",
		});
	} finally {
		bandhu.session_ui.unfreeze(froze);
	}

	const data = statusResult.message || {};
	set_log_book_menu(data.has_session ? data.status : null);

	if (!data.has_session) {
		renderNoSession(page, data);
		return;
	}

	cadSession = data;

	if (data.status === "Completed") {
		render_completed(page, data);
		return;
	}

	if (data.status === "Planned") {
		render_waiting_for_nurse(page, data);
		return;
	}

	const optionsResult = await frappe.call({
		method: "bandhu_app.bandhu_app.page.cad_form.cad_form.get_form_options",
	});
	formOptions = optionsResult.message || {
		major_states: [],
		other_states: [],
		major_sectors: [],
		quick_countries: [],
		state_countries: {},
	};

	await renderFrontDesk(page, data);
}

function renderNoSession(page, data) {
	page.main.html(
		'<div class="cad-dash">' +
			bandhu.session_ui.format_welcome() +
			'<div class="empty-state">' +
			frappe.utils.icon("calendar-off", "xl", "", "", "current-color empty-state-icon") +
			'<span class="empty-state-text">' +
			frappe.utils.escape_html(data.message || __("No session available.")) +
			"</span></div></div>"
	);
}

function render_waiting_for_nurse(page, data) {
	page.main.html(
		'<div class="cad-dash">' +
			bandhu.session_ui.format_welcome() +
			bandhu.session_ui.format_session_info(data) +
			'<div class="empty-state">' +
			frappe.utils.icon("hourglass", "xl", "", "", "current-color empty-state-icon") +
			'<span class="empty-state-text">' +
			__(
				"Waiting for the nurse to start this clinic session. Patients can't be registered yet."
			) +
			"</span></div></div>"
	);
}

function render_completed(page, data) {
	page.main.html(
		'<div class="cad-dash">' +
			bandhu.session_ui.format_welcome() +
			bandhu.session_ui.format_session_info(data) +
			'<div class="empty-state">' +
			frappe.utils.icon(
				"circle-check",
				"xl",
				"",
				"",
				"current-color empty-state-icon done"
			) +
			'<span class="empty-state-text">' +
			__("Session completed. No further patients can be registered.") +
			"</span></div></div>"
	);
}

async function renderFrontDesk(page, data) {
	const html =
		'<div class="cad-dash">' +
		bandhu.session_ui.format_welcome() +
		bandhu.session_ui.format_session_info(data) +
		renderSearchSection() +
		renderRegisterSection() +
		'<div class="cad-queue-section">' +
		'<h4 class="queue-head">' +
		__("Today's Queue") +
		'<span class="queue-meta cad-queue-count"></span>' +
		"</h4>" +
		'<div class="table-wrap">' +
		'<table class="table">' +
		"<thead><tr>" +
		"<th>" +
		__("Patient") +
		"</th>" +
		"<th>" +
		__("Clinic ID") +
		"</th>" +
		"<th>" +
		__("Stage") +
		"</th>" +
		"<th>" +
		__("In session") +
		"</th>" +
		"<th></th>" +
		"</tr></thead>" +
		'<tbody class="cad-queue-body"></tbody>' +
		"</table></div></div>" +
		"</div>";

	page.main.html(html);
	make_company_control(page);
	bindSearchEvents(page);
	bindRegisterEvents(page);
	await loadQueue(page);
	focus_scan_input(page);
}

// A USB barcode scanner is a keyboard: it types the Clinic ID and presses Enter. That only
// reaches the search box if the box already holds focus when the card is scanned.
function focus_scan_input(page) {
	page.main.find(".cad-search-input").trigger("focus");
}

// The CAD role holds no print permission on Patient, so /printview would refuse. The card
// comes back through the page's own role-gated endpoint instead.
async function print_patient_card(patient) {
	if (!patient) return;

	await bandhu.session_ui.print_from_endpoint(
		"bandhu_app.bandhu_app.page.cad_form.cad_form.get_patient_card_html",
		{ patient },
		__("Allow pop-ups for this site to print the patient card.")
	);
}

function renderSearchSection() {
	return (
		'<div class="cad-search-section">' +
		'<h4 class="queue-head">' +
		__("Find Existing Patient") +
		"</h4>" +
		'<div class="search-row">' +
		'<div class="search-field">' +
		frappe.utils.icon("search", "sm", "", "", "current-color search-field-icon") +
		'<input type="text" class="form-control cad-search-input" placeholder="' +
		frappe.utils.escape_html(
			__("Scan the patient's card, or search by Clinic ID, ABHA ID, Mobile, Name or DOB")
		) +
		'"></div>' +
		'<button class="btn btn-default cad-search-btn">' +
		__("Search") +
		"</button>" +
		'<button class="btn btn-default cad-scan-btn" title="' +
		frappe.utils.escape_html(__("Scan the patient's card with the camera")) +
		'">' +
		frappe.utils.icon("camera", "xs", "", "", "current-color") +
		__("Scan") +
		"</button>" +
		"</div>" +
		'<div class="cad-search-results"></div>' +
		"</div>"
	);
}

function renderRegisterSection() {
	return (
		'<div class="cad-register-section">' +
		'<button class="btn btn-primary cad-register-toggle-btn">' +
		frappe.utils.icon("user-plus", "xs", "", "", "current-color") +
		__("Register New Patient") +
		"</button>" +
		'<div class="cad-register-form">' +
		renderRegisterForm() +
		"</div>" +
		"</div>"
	);
}

function required_mark(required) {
	return required ? ' <span class="required-mark">*</span>' : "";
}

function render_field(field) {
	const input =
		'<input type="' +
		field.type +
		'" class="form-control cad-field" data-field="' +
		field.name +
		'" ' +
		(field.attrs || "") +
		">";
	return (
		'<div class="form-group' +
		(field.wide ? " field-wide" : "") +
		'">' +
		"<label>" +
		frappe.utils.escape_html(field.label) +
		required_mark(field.required) +
		"</label>" +
		input +
		"</div>"
	);
}

function render_fields(fields) {
	return fields.map(render_field).join("");
}

function render_company_field() {
	return '<div class="company-field"></div>';
}

function make_company_control(page) {
	company_control = frappe.ui.form.make_control({
		parent: page.main.find(".company-field"),
		df: {
			fieldtype: "Link",
			fieldname: "company_name",
			label: __("Name of Company"),
			options: "Bandhu Company",
		},
		render_input: true,
	});
}

function reset_register_form(page) {
	page.main.find(".cad-register-form").hide().html(renderRegisterForm());
	make_company_control(page);
	focus_scan_input(page);
}

function render_field_note(text) {
	return (
		'<div class="form-group field-wide field-note">' +
		frappe.utils.escape_html(text) +
		"</div>"
	);
}

function render_district_field() {
	return (
		'<div class="form-group field-wide">' +
		"<label>" +
		frappe.utils.escape_html(__("Native District")) +
		"</label>" +
		'<select class="form-control cad-field district-select" data-field="native_district" disabled>' +
		'<option value="">' +
		frappe.utils.escape_html(__("-- Select a native state first --")) +
		"</option>" +
		"</select>" +
		"</div>"
	);
}

function render_other_picker(options, placeholderLabel) {
	const optionHtml = options
		.map(
			(option) =>
				'<option value="' +
				frappe.utils.escape_html(option) +
				'">' +
				frappe.utils.escape_html(option) +
				"</option>"
		)
		.join("");
	return (
		'<select class="form-control other-picker" hidden>' +
		'<option value="">' +
		frappe.utils.escape_html(placeholderLabel) +
		"</option>" +
		optionHtml +
		"</select>"
	);
}

function render_tab_group(config) {
	const buttons = config.options
		.map((option) => {
			const isDefault = option === config.defaultValue;
			return (
				'<button type="button" class="btn btn-default tab-btn' +
				(isDefault ? " is-selected" : "") +
				'" data-value="' +
				frappe.utils.escape_html(option) +
				'">' +
				frappe.utils.escape_html(__(option)) +
				"</button>"
			);
		})
		.join("");
	return (
		'<div class="form-group tab-group-wrap" data-mode="' +
		config.mode +
		'">' +
		"<label>" +
		frappe.utils.escape_html(config.label) +
		required_mark(config.required) +
		"</label>" +
		'<input type="hidden" class="cad-field" data-field="' +
		config.field +
		'" value="' +
		frappe.utils.escape_html(config.defaultValue || "") +
		'">' +
		'<div class="tab-btn-group">' +
		buttons +
		"</div>" +
		(config.otherPickerHtml || "") +
		(config.detailFieldHtml || "") +
		"</div>"
	);
}

function render_sex_group() {
	return render_tab_group({
		field: "sex",
		label: __("Sex"),
		options: formOptions.genders || [],
		mode: "direct",
		required: true,
	});
}

function render_country_group() {
	const quick_countries = formOptions.quick_countries || [];
	return render_tab_group({
		field: "native_country",
		label: __("Country"),
		options: quick_countries.concat(["Other"]),
		mode: "picker",
		defaultValue: quick_countries[0],
		detailFieldHtml:
			'<input type="text" class="form-control cad-field detail-field" data-field="specify_native_country" placeholder="' +
			frappe.utils.escape_html(__("Specify country")) +
			'" hidden>',
	});
}

function states_of(country, states) {
	return (states || []).filter((state) => formOptions.state_countries[state] === country);
}

function render_native_place(country) {
	const major_states = states_of(country, formOptions.major_states);
	const other_states = states_of(country, formOptions.other_states);
	if (!major_states.length && !other_states.length) return "";

	return render_state_group(major_states, other_states) + render_district_field();
}

function render_state_group(major_states, other_states) {
	return render_tab_group({
		field: "native_state",
		label: __("Native State"),
		options: major_states.concat(["Other"]),
		mode: "picker",
		otherPickerHtml: render_other_picker(other_states, __("-- Select State --")),
	});
}

function render_occupation_group() {
	if (
		!(formOptions.major_occupations || []).length &&
		!(formOptions.other_occupations || []).length
	) {
		return "";
	}

	return render_tab_group({
		field: "occupation",
		label: __("Occupation"),
		options: (formOptions.major_occupations || []).concat(["Other"]),
		mode: "picker",
		otherPickerHtml: render_other_picker(
			formOptions.other_occupations || [],
			__("-- Select Occupation --")
		),
	});
}

function render_sector_group() {
	return render_tab_group({
		field: "sector",
		label: __("Sector of Employment"),
		options: (formOptions.major_sectors || []).concat(["Other"]),
		mode: "direct",
		detailFieldHtml:
			'<input type="text" class="form-control cad-field detail-field" data-field="specify_sector" placeholder="' +
			frappe.utils.escape_html(__("Specify sector")) +
			'" hidden>',
	});
}

function renderRegisterForm() {
	return (
		'<div class="register-grid">' +
		render_field(NAME_FIELD) +
		render_sex_group() +
		render_fields(AGE_AND_DOB_FIELDS) +
		render_field_note(__("Age or Date of Birth is required.")) +
		render_fields(MEASUREMENT_FIELDS) +
		render_country_group() +
		'<div class="native-place">' +
		render_native_place((formOptions.quick_countries || [])[0]) +
		"</div>" +
		render_occupation_group() +
		render_sector_group() +
		render_company_field() +
		render_fields(CONTACT_FIELDS) +
		"</div>" +
		'<div class="register-actions">' +
		'<button class="btn btn-primary cad-register-submit">' +
		__("Register & Add to Queue") +
		"</button>" +
		"</div>"
	);
}

function bindSearchEvents(page) {
	page.main
		.off("click", ".cad-search-btn")
		.on("click", ".cad-search-btn", () => searchPatients(page));

	page.main.off("keypress", ".cad-search-input").on("keypress", ".cad-search-input", (event) => {
		if (event.which === 13) searchPatients(page);
	});

	page.main
		.off("click", ".cad-scan-btn")
		.on("click", ".cad-scan-btn", () => openCardScanner(page));

	// bound before the row handler so printing a card does not also queue the patient
	page.main.off("click", ".pr-print-btn").on("click", ".pr-print-btn", function (event) {
		event.stopPropagation();
		print_patient_card($(this).data("patient"));
	});

	// bound before the row handler so the explicit button and a stray row tap do not both fire
	page.main.off("click", ".pr-queue-btn").on("click", ".pr-queue-btn", function (event) {
		event.stopPropagation();
		confirm_add_to_queue(page, $(this).data("patient"));
	});

	page.main.off("click", ".patient-result-row").on("click", ".patient-result-row", function () {
		confirm_add_to_queue(page, $(this).data("patient"));
	});

	page.main.off("click", ".cad-search-clear").on("click", ".cad-search-clear", function () {
		clear_search_results(page);
	});

	page.main.off("click", ".queue-print-card").on("click", ".queue-print-card", function (event) {
		event.preventDefault();
		print_patient_card($(this).data("patient"));
	});

	page.main
		.off("click", ".queue-cancel-visit")
		.on("click", ".queue-cancel-visit", function (event) {
			event.preventDefault();
			cancel_queued_visit(page, $(this).data("encounter"), $(this).data("patient-name"));
		});
}

function confirm_add_to_queue(page, patient) {
	frappe.confirm(__("Add this patient to today's queue?"), async () => {
		await addPatientToQueue(page, patient, () => {
			clear_search_results(page);
		});
	});
}

// A patient who walks out before being seen has to leave the boards, but deleting the queue row
// would only bring it back on the encounter's next save — sync_to_queue rebuilds it from the
// encounter, so the encounter is what has to end.
function cancel_queued_visit(page, encounter, patient_name) {
	frappe.prompt(
		{
			fieldtype: "Small Text",
			fieldname: "reason",
			label: __("Why is the visit ending?"),
			description: __("They will drop off the doctor and nurse boards."),
			reqd: 1,
		},
		async (values) => {
			frappe.dom.freeze();
			try {
				await frappe.call({
					method: "bandhu_app.bandhu_app.page.cad_form.cad_form.cancel_visit",
					args: {
						encounter: encounter,
						session: cadSession.session_name,
						reason: values.reason,
					},
				});
			} finally {
				frappe.dom.unfreeze();
			}
			await loadQueue(page);
		},
		__("End {0}'s visit without treatment", [
			frappe.utils.escape_html(patient_name || __("this patient")),
		]),
		__("End Visit")
	);
}

// A USB scanner is a keyboard and needs no code here (see focus_scan_input above); this is
// for staff without one — decode the card's QR through the device camera instead.
function openCardScanner(page) {
	// frappe.ui.Scanner fails silently to the console on a denied or unsupported camera;
	// catching it here up front is what tells the CAD why nothing opened.
	if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
		frappe.msgprint(
			__("Camera scanning needs a supported browser over HTTPS. Type the Clinic ID instead.")
		);
		return;
	}

	new frappe.ui.Scanner({
		dialog: true,
		multiple: false,
		on_scan(data) {
			const clinicId = data && data.result && data.result.text;
			if (!clinicId) return;

			page.main.find(".cad-search-input").val(clinicId);
			searchPatients(page);
		},
	});
}

async function searchPatients(page) {
	const query = (page.main.find(".cad-search-input").val() || "").trim();
	if (!query) return;

	if (query.length < MIN_SEARCH_LENGTH) {
		frappe.msgprint(__("Type at least {0} characters to search.", [MIN_SEARCH_LENGTH]));
		return;
	}

	let found;
	frappe.dom.freeze();
	try {
		const response = await frappe.call({
			method: "bandhu_app.bandhu_app.page.cad_form.cad_form.search_patient",
			args: { query },
		});
		found = response.message || {};
	} finally {
		frappe.dom.unfreeze();
	}

	const results = found.results || [];
	const scanned = match_scanned_card(query, results);
	if (scanned) {
		queue_scanned_patient(page, scanned);
		return;
	}

	renderSearchResults(page, results, found.capped);
}

function clear_search_results(page) {
	page.main.find(".cad-search-results").empty();
	page.main.find(".cad-search-input").val("");
	focus_scan_input(page);
}

// Ten digits is the current Clinic ID; BMC-##### is the format issued before this one and
// still printed on cards in circulation.
const CLINIC_ID_PATTERN = /^(?:\d{10}|BMC-\d+)$/i;

function match_scanned_card(query, results) {
	if (!CLINIC_ID_PATTERN.test(query)) return null;

	const exact = results.filter(
		(patient) => (patient.custom_bandhu_id || "").toUpperCase() === query.toUpperCase()
	);

	// Anything other than a single exact hit goes to the normal list, so the CAD sees the
	// ambiguity rather than having the screen pick a patient for them.
	return exact.length === 1 ? exact[0] : null;
}

function format_follow_up(patient) {
	if (!patient.follow_up_date) return "";

	return __("Follow-up {0}", [frappe.datetime.str_to_user(patient.follow_up_date)]);
}

function queue_scanned_patient(page, patient) {
	// frappe.confirm appends its message as HTML (frappe/public/js/frappe/ui/messages.js:48) and
	// __() substitutes {0} verbatim, so a patient name is an injection point until it is escaped.
	const follow_up = format_follow_up(patient);
	frappe.confirm(
		__("Add {0} ({1}) to today's queue?", [
			frappe.utils.escape_html(patient.patient_name || ""),
			frappe.utils.escape_html(patient.custom_bandhu_id || ""),
		]) + (follow_up ? "<br>" + frappe.utils.escape_html(follow_up) : ""),
		async () => {
			await addPatientToQueue(page, patient.name, () => {
				clear_search_results(page);
			});
		},
		() => {
			page.main.find(".cad-search-input").val("").trigger("focus");
		}
	);
}

function renderSearchResults(page, results, capped) {
	const container = page.main.find(".cad-search-results");
	if (!results.length) {
		container.html(
			'<div class="empty-state"><span class="empty-state-text">' +
				__("No matching patients.") +
				"</span></div>"
		);
		return;
	}

	const rows = results
		.map((patient) => {
			const meta = [
				bandhu.session_ui.group_clinic_id(patient.custom_bandhu_id),
				patient.sex,
				patient.age,
				format_follow_up(patient),
			]
				.filter(Boolean)
				.map(frappe.utils.escape_html)
				.join(" &bull; ");
			return (
				'<div class="patient-result-row" data-patient="' +
				frappe.utils.escape_html(patient.name) +
				'">' +
				'<div class="pr-info">' +
				'<span class="pr-name">' +
				frappe.utils.escape_html(patient.patient_name || "") +
				"</span>" +
				'<span class="pr-meta">' +
				meta +
				"</span>" +
				"</div>" +
				'<div class="pr-actions">' +
				'<button class="btn btn-xs btn-default pr-print-btn" data-patient="' +
				frappe.utils.escape_html(patient.name) +
				'">' +
				__("Print Card") +
				"</button>" +
				'<button class="btn btn-xs btn-default pr-queue-btn" data-patient="' +
				frappe.utils.escape_html(patient.name) +
				'">' +
				__("Add to Queue") +
				"</button>" +
				"</div>" +
				"</div>"
			);
		})
		.join("");

	const heading = capped
		? __("First {0} matches. Narrow the search if the patient is not here.", [results.length])
		: __("{0} matching patients", [results.length]);

	container.html(
		'<div class="pr-summary">' +
			'<span class="pr-summary-text">' +
			frappe.utils.escape_html(heading) +
			"</span>" +
			'<button type="button" class="btn btn-xs btn-default cad-search-clear">' +
			__("Clear") +
			"</button></div>" +
			rows
	);
}

function bindRegisterEvents(page) {
	page.main
		.off("click", ".cad-register-toggle-btn")
		.on("click", ".cad-register-toggle-btn", function () {
			const form = page.main.find(".cad-register-form").toggle();
			$(this)
				.toggleClass("btn-primary", !form.is(":visible"))
				.toggleClass("btn-default", form.is(":visible"));
		});

	page.main
		.off("input", '.cad-field[data-field="age"]')
		.on("input", '.cad-field[data-field="age"]', function () {
			const dobField = page.main.find('.cad-field[data-field="dob"]');
			if (is_dob_typed(dobField)) return;

			const age = parseInt($(this).val(), 10);

			if (!Number.isInteger(age) || age < 0 || age > MAX_PLAUSIBLE_AGE) {
				dobField.val("").removeData("derived");
				return;
			}

			const derived = new Date().getFullYear() - age + "-01-01";
			dobField.val(derived).data("derived", derived);
		})
		.off("change", '.cad-field[data-field="age"]')
		.on("change", '.cad-field[data-field="age"]', function () {
			const dob_field = page.main.find('.cad-field[data-field="dob"]');
			if (is_dob_typed(dob_field)) dob_field.trigger("input");
		});

	page.main
		.off("input", '.cad-field[data-field="dob"]')
		.on("input", '.cad-field[data-field="dob"]', function () {
			$(this).removeData("derived");
			const ageField = page.main.find('.cad-field[data-field="age"]');
			const age = years_since($(this).val());

			if (age === null || age > MAX_PLAUSIBLE_AGE) {
				if (ageField.val() && ageField.val() === ageField.data("derived")) {
					ageField.val("").removeData("derived");
				}
				return;
			}

			ageField.val(age).data("derived", String(age));
		});

	page.main.off("click", ".tab-btn").on("click", ".tab-btn", function () {
		if ($(this).hasClass("is-selected")) return;

		const wrap = $(this).closest(".tab-group-wrap");
		wrap.find(".tab-btn").removeClass("is-selected");
		$(this).addClass("is-selected");

		const value = $(this).data("value");
		const isOther = value === "Other";
		const hiddenField = wrap.find("input.cad-field");

		if (wrap.data("mode") === "picker") {
			hiddenField.val(isOther ? "" : value);
			wrap.find(".other-picker").prop("hidden", !isOther).val("");
		} else {
			hiddenField.val(value);
		}
		wrap.find(".detail-field").prop("hidden", !isOther).val("");

		if (hiddenField.data("field") === "native_country")
			page.main.find(".native-place").html(render_native_place(hiddenField.val()));
		if (hiddenField.data("field") === "native_state")
			loadDistrictSuggestions(page, hiddenField.val());
	});

	page.main.off("change", ".other-picker").on("change", ".other-picker", function () {
		const wrap = $(this).closest(".tab-group-wrap");
		const hiddenField = wrap.find("input.cad-field");
		hiddenField.val($(this).val());

		if (hiddenField.data("field") === "native_country")
			page.main.find(".native-place").html(render_native_place(hiddenField.val()));
		if (hiddenField.data("field") === "native_state")
			loadDistrictSuggestions(page, hiddenField.val());
	});

	page.main
		.off("click", ".cad-register-submit")
		.on("click", ".cad-register-submit", () => submit_registration_once(page));
}

async function loadDistrictSuggestions(page, state) {
	const select = page.main.find(".district-select");
	select
		.empty()
		.append(
			'<option value="">' +
				frappe.utils.escape_html(__("-- Select District --")) +
				"</option>"
		)
		.prop("disabled", true);
	if (!state) return;

	const response = await frappe.call({
		method: "bandhu_app.bandhu_app.utils.state_districts.get_districts",
		args: { state },
	});
	if (page.main.find('.cad-field[data-field="native_state"]').val() !== state) return;

	const districts = (response && response.message) || [];
	select.append(
		districts
			.map(
				(district) =>
					'<option value="' +
					frappe.utils.escape_html(district) +
					'">' +
					frappe.utils.escape_html(district) +
					"</option>"
			)
			.join("")
	);
	select.prop("disabled", false);
}

function is_dob_typed(dob_field) {
	return Boolean(dob_field.val()) && dob_field.val() !== dob_field.data("derived");
}

function years_since(date_string) {
	const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date_string || "");
	if (!parts) return null;

	const [birth_year, birth_month, birth_day] = parts.slice(1).map(Number);
	const today = new Date();
	let age = today.getFullYear() - birth_year;
	const before_birthday =
		today.getMonth() + 1 < birth_month ||
		(today.getMonth() + 1 === birth_month && today.getDate() < birth_day);
	if (before_birthday) age -= 1;

	return age < 0 ? null : age;
}

let registration_in_flight = false;

async function submit_registration_once(page) {
	if (registration_in_flight) return;
	registration_in_flight = true;
	try {
		await submitRegistration(page);
	} finally {
		registration_in_flight = false;
	}
}

async function submitRegistration(page) {
	const values = {};
	page.main.find(".cad-field").each(function () {
		values[$(this).data("field")] = $(this).val();
	});

	if (!values.full_name || !values.full_name.trim()) {
		frappe.msgprint(__("Full name is required."));
		return;
	}
	const hasAge = values.age !== undefined && values.age !== "";
	if (!values.dob && !hasAge) {
		frappe.msgprint(__("Enter the date of birth, or an approximate age if it isn't known."));
		return;
	}
	if (!values.sex) {
		frappe.msgprint(__("Please select sex."));
		return;
	}
	if (values.mobile && !/^\d{10}$/.test(values.mobile.trim())) {
		frappe.msgprint(__("Mobile number must be 10 digits."));
		return;
	}
	if (values.height_cm && flt(values.height_cm) < 0) {
		frappe.msgprint(__("Height cannot be negative."));
		return;
	}
	if (values.weight_kg && flt(values.weight_kg) < 0) {
		frappe.msgprint(__("Weight cannot be negative."));
		return;
	}

	const args = {
		full_name: values.full_name.trim(),
		sex: values.sex,
		session: cadSession.session_name,
	};
	if (values.dob) args.dob = values.dob;
	if (hasAge) args.age = values.age;
	if (values.mobile) args.mobile = values.mobile;
	if (values.height_cm) args.height_cm = values.height_cm;
	if (values.weight_kg) args.weight_kg = values.weight_kg;
	if (values.native_country) args.native_country = values.native_country;
	if (values.specify_native_country) args.specify_native_country = values.specify_native_country;
	if (values.native_state) args.native_state = values.native_state;
	if (values.native_district) args.native_district = values.native_district;
	if (values.occupation) args.occupation = values.occupation;
	if (values.sector) args.sector = values.sector;
	if (values.specify_sector) args.specify_sector = values.specify_sector;
	const company_name = company_control && company_control.get_value();
	if (company_name) args.company_name = company_name;
	if (values.abha_id) args.abha_id = values.abha_id;

	const existing = await find_possible_duplicate(args);
	if (existing && !(await confirm_register_anyway(page, existing))) return;

	frappe.dom.freeze();
	let patient;
	try {
		const response = await frappe.call({
			method: "bandhu_app.bandhu_app.page.cad_form.cad_form.register_patient",
			args,
		});
		patient = response.message;
	} finally {
		frappe.dom.unfreeze();
	}

	if (!patient) return;

	await addPatientToQueue(page, patient, () => reset_register_form(page));

	// No print prompt here. The patient's row in the queue carries its own Print Card
	// button, so the card can be printed now or at any point during the visit without a
	// dialog interrupting the next registration.
	frappe.show_alert({ message: __("Patient registered."), indicator: "green" });
}

async function find_possible_duplicate(args) {
	const response = await frappe.call({
		method: "bandhu_app.bandhu_app.page.cad_form.cad_form.find_possible_duplicate",
		args: {
			full_name: args.full_name,
			dob: args.dob,
			age: args.age,
			mobile: args.mobile,
			abha_id: args.abha_id,
		},
	});
	return response.message;
}

function confirm_register_anyway(page, existing) {
	return new Promise((resolve) => {
		const label = [
			existing.patient_name,
			bandhu.session_ui.group_clinic_id(existing.clinic_id),
			existing.age,
		]
			.filter(Boolean)
			.join(" · ");

		const dialog = new frappe.ui.Dialog({
			title: __("Already registered?"),
			fields: [
				{
					fieldtype: "HTML",
					options:
						"<p>" +
						__("{0} is already on the patient list, with {1}.", [
							"<b>" + frappe.utils.escape_html(label) + "</b>",
							frappe.utils.escape_html(existing.matched_on),
						]) +
						"</p><p>" +
						__(
							"Registering again gives this person a second Clinic ID and a second card."
						) +
						"</p>",
				},
			],
			primary_action_label: __("Add to queue"),
			primary_action: async () => {
				dialog.hide();
				resolve(false);
				await addPatientToQueue(page, existing.name, () => reset_register_form(page));
			},
			secondary_action_label: __("Register as new"),
			secondary_action: () => {
				dialog.hide();
				resolve(true);
			},
		});

		dialog.$wrapper.on("hidden.bs.modal", () => resolve(false));
		dialog.show();
	});
}

async function addPatientToQueue(page, patient, onQueued) {
	frappe.dom.freeze();
	try {
		await frappe.call({
			method: "bandhu_app.bandhu_app.page.cad_form.cad_form.create_encounter",
			args: { patient, session: cadSession.session_name },
		});
	} finally {
		frappe.dom.unfreeze();
	}

	onQueued();
	await loadQueue(page);
}

async function loadQueue(page) {
	const response = await frappe.call({
		method: "bandhu_app.bandhu_app.page.cad_form.cad_form.get_today_queue",
		args: { session: cadSession.session_name },
	});
	renderQueueTable(page, response.message || []);
}

function renderQueueTable(page, rows) {
	const visiting = rows.filter((row) => row.current_stage !== "Cancelled").length;
	page.main.find(".cad-queue-count").text(" (" + visiting + ")");
	const body = page.main.find(".cad-queue-body");

	if (!rows.length) {
		body.html(
			'<tr><td colspan="5" class="queue-empty">' +
				__("No patients in queue yet.") +
				"</td></tr>"
		);
		return;
	}

	const html = rows
		.map(
			(row) =>
				"<tr>" +
				"<td>" +
				frappe.utils.escape_html(row.patient_name || "") +
				"</td>" +
				'<td class="queue-clinic-id">' +
				frappe.utils.escape_html(bandhu.session_ui.group_clinic_id(row.clinic_id)) +
				"</td>" +
				"<td>" +
				format_stage_badge(row.current_stage) +
				"</td>" +
				'<td class="queue-in-session">' +
				format_time_in_session(row) +
				"</td>" +
				'<td class="queue-row-actions">' +
				render_row_menu(row) +
				"</td>" +
				"</tr>"
		)
		.join("");

	body.html(html);
}

// Every row carries the menu, including finished ones, so the actions column keeps a single
// shape down the table. Print Card lives in it rather than beside it: the queue is the screen
// the front desk reads, and a button on every row competed with the patient names for it.
function render_row_menu(row) {
	const canCancel = row.encounter && !QUEUE_TERMINAL_STAGES.has(row.current_stage);
	return (
		'<div class="dropdown queue-more">' +
		'<button type="button" class="btn btn-sm btn-default queue-more-btn" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false" title="' +
		frappe.utils.escape_html(__("More actions")) +
		'">' +
		frappe.utils.icon("ellipsis", "sm", "", "", "current-color") +
		"</button>" +
		'<ul class="dropdown-menu dropdown-menu-right" role="menu">' +
		'<li><a class="dropdown-item queue-print-card" data-patient="' +
		frappe.utils.escape_html(row.patient || "") +
		'">' +
		__("Print Card") +
		"</a></li>" +
		(canCancel
			? '<li><a class="dropdown-item text-danger queue-cancel-visit" data-encounter="' +
			  frappe.utils.escape_html(row.encounter || "") +
			  '" data-patient-name="' +
			  frappe.utils.escape_html(row.patient_name || "") +
			  '">' +
			  __("Cancel Visit") +
			  "</a></li>"
			: "") +
		"</ul></div>"
	);
}

function format_time_in_session(row) {
	if (!row.queued_at || QUEUE_TERMINAL_STAGES.has(row.current_stage)) return "";

	return frappe.datetime.comment_when(row.queued_at, true);
}

// Status was a second column that only ever restated the stage (Completed reads Done, every
// other stage reads Active), so the badge carries both: colour for how the visit ended,
// wording for where the patient is.
const QUEUE_TERMINAL_STAGES = new Set(["Completed", "Cancelled"]);

const QUEUE_STAGE_BADGES = {
	Waiting: { theme: "amber", variant: "subtle" },
	"With Doctor": { theme: "blue", variant: "subtle" },
	"With Nurse (Test)": { theme: "blue", variant: "subtle" },
	"With Nurse (Medicine)": { theme: "blue", variant: "subtle" },
	Completed: { theme: "green", variant: "subtle" },
	Cancelled: { theme: "red", variant: "subtle" },
};

function format_stage_badge(stage) {
	if (!stage) return "";
	const badge = QUEUE_STAGE_BADGES[stage] || { theme: "", variant: "subtle" };
	return bandhu.session_ui.format_badge(__(stage), badge.theme, badge.variant);
}

function set_log_book_menu(status) {
	log_book_menu_item.parent().toggleClass("hide", !LOG_BOOK_OPEN_STATUSES.includes(status));
}

async function open_log_book_dialog() {
	const session_name = cadSession.session_name;
	const response = await frappe.call({
		method: "bandhu_app.bandhu_app.page.cad_form.cad_form.get_log_book",
		args: { session: session_name },
	});
	const log_book = response.message || {};

	const dialog = new frappe.ui.Dialog({
		title: __("Log Book"),
		fields: [
			{
				fieldname: "departure_time",
				fieldtype: "Time",
				label: __("Departure Time"),
				default: log_book.departure_time,
			},
			{
				fieldname: "arrival_time",
				fieldtype: "Time",
				label: __("Arrival Time"),
				default: log_book.arrival_time,
			},
			{
				fieldname: "distance_travelled_km",
				fieldtype: "Float",
				label: __("Distance Travelled (km)"),
				precision: 1,
				non_negative: 1,
				default: log_book.distance_travelled_km,
			},
		],
		primary_action_label: __("Save"),
		primary_action: (values) => save_log_book(dialog, session_name, values),
	});
	dialog.show();
}

async function save_log_book(dialog, session_name, values) {
	if (log_book_save_pending) return;

	if (!Object.keys(values).length) {
		frappe.show_alert({ message: __("Fill in the log book first."), indicator: "orange" });
		return;
	}

	log_book_save_pending = true;
	let response;
	try {
		response = await frappe.call({
			method: "bandhu_app.bandhu_app.page.cad_form.cad_form.save_log_book",
			args: { session: session_name, ...values },
		});
	} finally {
		log_book_save_pending = false;
	}
	if (!response.message) return;
	dialog.hide();
	frappe.show_alert({ message: __("Log book saved"), indicator: "green" });
}

frappe.pages["cad-form"].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __("CAD"),
		single_column: true,
	});

	page.set_secondary_action(
		__("My Schedule"),
		() => frappe.set_route("my-schedule"),
		"calendar"
	);
	log_book_menu_item = page.add_custom_menu_item(
		page.menu,
		__("Log Book"),
		open_log_book_dialog,
		false,
		null,
		"book-open"
	);
	page.add_custom_menu_item(page.menu, __("Refresh"), refresh_board, false, null, "refresh");
	set_log_book_menu(null);

	cadPage = page;
};

// Desk keeps this page's DOM and module state alive across route changes, so the queue would
// otherwise still show the state it had when the CAD left the page. Only the queue is reloaded
// when the front desk is already up -- a full re-render would wipe a half-typed registration.
async function refresh_board() {
	await frappe.require(SESSION_UI_ASSET);
	const load = cadPage.main.find(".cad-queue-body").length ? loadQueue : loadDashboard;
	await bandhu.session_ui.refresh_page(
		cadPage,
		(await session_is_unchanged()) ? load : loadDashboard
	);
	bandhu.session_ui.subscribe_to_board_updates(
		"cad-form",
		() => (cadSession ? cadSession.session_name : null),
		refresh_board
	);
}

async function session_is_unchanged() {
	if (!cadSession) return true;

	const response = await frappe.call({
		method: "bandhu_app.bandhu_app.page.cad_form.cad_form.get_session_status",
	});
	const status = response.message || {};
	return status.session_name === cadSession.session_name && status.status === cadSession.status;
}

frappe.pages["cad-form"].on_page_show = refresh_board;
