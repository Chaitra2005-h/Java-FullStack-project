
package com.lifeline;

import java.io.BufferedWriter;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import jakarta.annotation.PreDestroy;

@RestController
@RequestMapping("/api")
@CrossOrigin(origins = "*")
public class LifeLineController {

    private final JdbcTemplate jdbc;

    // Multithreading: background task for audit logging
    private final ExecutorService auditExecutor =
            Executors.newSingleThreadExecutor();

    public LifeLineController(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private static final Set<String> BLOOD_GROUPS =
            Set.of("A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-");

    // ------------------------------------------------
    // 1. SEARCH DONORS
    // GET /api/donors/search?bloodGroup=O+&city=Mumbai
    // ------------------------------------------------

    @GetMapping("/donors/search")
    public List<Map<String, Object>> searchDonors(
            @RequestParam String bloodGroup,
            @RequestParam String city) {

        String sql = """
                SELECT id, name, blood_group, city,
                       registered_on, phone
                FROM donors
                WHERE blood_group = ?
                AND LOWER(city) = LOWER(?)
                AND consent = TRUE
                ORDER BY registered_on DESC
                """;

        List<Map<String, Object>> donors = jdbc.query(
                sql,
                (rs, rowNum) -> {

                    Map<String, Object> donor = new LinkedHashMap<>();

                    donor.put("id", rs.getLong("id"));
                    donor.put("name", rs.getString("name"));
                    donor.put("bloodGroup", rs.getString("blood_group"));
                    donor.put("city", rs.getString("city"));

                    Timestamp registered =
                            rs.getTimestamp("registered_on");

                    donor.put("registeredOn",
                            registered == null ? null :
                            registered.toLocalDateTime()
                                    .toLocalDate().toString());

                    String phone = rs.getString("phone");

                    donor.put("maskedPhone",
                            phone.substring(0, 2) +
                            "******" +
                            phone.substring(phone.length() - 2));

                    return donor;
                },
                bloodGroup.trim().toUpperCase(),
                city.trim()
        );

        audit("Donor search performed");

        return donors;
    }


    // ------------------------------------------------
    // 2. SHOW DONOR CONTACT
    // GET /api/donors/{id}/contact
    // ------------------------------------------------

    @GetMapping("/donors/{id}/contact")
    public ResponseEntity<?> getContact(@PathVariable Long id) {

        List<String> phones = jdbc.query(
                "SELECT phone FROM donors WHERE id = ? AND consent = TRUE",
                (rs, rowNum) -> rs.getString("phone"),
                id
        );

        if (phones.isEmpty()) {
            return ResponseEntity.notFound().build();
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("phone", phones.get(0));

        audit("Donor contact viewed: ID " + id);

        return ResponseEntity.ok(result);
    }


    // ------------------------------------------------
    // 3. REGISTER DONOR
    // POST /api/donors
    // ------------------------------------------------

    @PostMapping("/donors")
    public ResponseEntity<?> registerDonor(
            @RequestBody Map<String, Object> data) {

        Map<String, String> errors = new LinkedHashMap<>();

        String name = value(data, "name");
        String bloodGroup = value(data, "bloodGroup").toUpperCase();
        String phone = value(data, "phone");
        String email = value(data, "email");
        String city = value(data, "city");

        int age = number(data, "age", errors);

        boolean consent =
                Boolean.parseBoolean(value(data, "consent"));

        if (name.isBlank()) {
            errors.put("name", "Name is required.");
        }

        if (age < 18 || age > 65) {
            errors.put("age", "Age must be between 18 and 65.");
        }

        if (!BLOOD_GROUPS.contains(bloodGroup)) {
            errors.put("bloodGroup", "Select a valid blood group.");
        }

        if (!phone.matches("[6-9][0-9]{9}")) {
            errors.put("phone", "Enter a valid 10-digit mobile number.");
        }

        if (!email.matches("^[A-Za-z0-9+_.-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$")) {
            errors.put("email", "Enter a valid email address.");
        }

        if (city.isBlank()) {
            errors.put("city", "City is required.");
        }

        if (!consent) {
            errors.put("consent", "Your consent is required.");
        }

        if (!errors.isEmpty()) {
            return validationError(errors);
        }

        String sql = """
                INSERT INTO donors
                (name, age, blood_group, phone, email, city, consent)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """;

        KeyHolder keyHolder = new GeneratedKeyHolder();

        jdbc.update(connection -> {
            var statement = connection.prepareStatement(
                    sql, Statement.RETURN_GENERATED_KEYS);

            statement.setString(1, name);
            statement.setInt(2, age);
            statement.setString(3, bloodGroup);
            statement.setString(4, phone);
            statement.setString(5, email);
            statement.setString(6, city);
            statement.setBoolean(7, consent);

            return statement;
        }, keyHolder);

       // long id = keyHolder.getKey().longValue();
Number id = keyHolder.getKeyList().get(0).get("ID") instanceof Number
        ? (Number) keyHolder.getKeyList().get(0).get("ID")
        : null;
        Map<String, Object> result = new LinkedHashMap<>();

        result.put("id", id);
        result.put("name", name);
        result.put("age", age);
        result.put("bloodGroup", bloodGroup);
        result.put("city", city);
        result.put("registeredOn", LocalDate.now().toString());

        audit("New donor registered: ID " + id);

        return ResponseEntity.ok(result);
    }


    // ------------------------------------------------
    // 4. SUBMIT BLOOD REQUEST
    // POST /api/requests
    // ------------------------------------------------

    @PostMapping("/requests")
    public ResponseEntity<?> submitRequest(
            @RequestBody Map<String, Object> data) {

        Map<String, String> errors = new LinkedHashMap<>();

        String requester = value(data, "requester");
        String phone = value(data, "phone");
        String bloodGroup = value(data, "bloodGroup").toUpperCase();
        String hospital = value(data, "hospital");
        String city = value(data, "city");
        String urgency = value(data, "urgency");
        String requiredByText = value(data, "requiredBy");

        int units = number(data, "units", errors);

        if (requester.isBlank()) {
            errors.put("requester", "Requester name is required.");
        }

        if (!phone.matches("[6-9][0-9]{9}")) {
            errors.put("phone", "Enter a valid 10-digit mobile number.");
        }

        if (!BLOOD_GROUPS.contains(bloodGroup)) {
            errors.put("bloodGroup", "Select a valid blood group.");
        }

        if (units < 1 || units > 20) {
            errors.put("units", "Units must be between 1 and 20.");
        }

        if (hospital.isBlank()) {
            errors.put("hospital", "Hospital name is required.");
        }

        if (city.isBlank()) {
            errors.put("city", "City is required.");
        }

        if (!urgency.equals("Normal") && !urgency.equals("Urgent")) {
            errors.put("urgency", "Select a valid urgency.");
        }

        LocalDate requiredBy = null;

        try {
            requiredBy = LocalDate.parse(requiredByText);

            if (requiredBy.isBefore(LocalDate.now())) {
                errors.put("requiredBy", "Date cannot be in the past.");
            }

        } catch (DateTimeParseException e) {
            errors.put("requiredBy", "Enter a valid required date.");
        }

        if (!errors.isEmpty()) {
            return validationError(errors);
        }

        String sql = """
                INSERT INTO blood_requests
                (requester, phone, blood_group, units,
                 hospital, city, urgency, required_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """;

        KeyHolder keyHolder = new GeneratedKeyHolder();

        LocalDate finalRequiredBy = requiredBy;

        jdbc.update(connection -> {
            var statement = connection.prepareStatement(
                    sql, Statement.RETURN_GENERATED_KEYS);

            statement.setString(1, requester);
            statement.setString(2, phone);
            statement.setString(3, bloodGroup);
            statement.setInt(4, units);
            statement.setString(5, hospital);
            statement.setString(6, city);
            statement.setString(7, urgency);
            statement.setDate(8,
                    java.sql.Date.valueOf(finalRequiredBy));

            return statement;
        }, keyHolder);

        //long id = keyHolder.getKey().longValue();
Number id = keyHolder.getKeyList().get(0).get("ID") instanceof Number
        ? (Number) keyHolder.getKeyList().get(0).get("ID")
        : null;
        // Count matching donors using the database
        Integer matchingDonors = jdbc.queryForObject(
                """
                SELECT COUNT(*) FROM donors
                WHERE blood_group = ?
                AND LOWER(city) = LOWER(?)
                AND consent = TRUE
                """,
                Integer.class,
                bloodGroup,
                city
        );

        Map<String, Object> result = new LinkedHashMap<>();

        result.put("id", id);
        result.put("bloodGroup", bloodGroup);
        result.put("city", city);
        result.put("urgency", urgency);
        result.put("matchingDonors", matchingDonors);

        audit("Blood request submitted: ID " + id);

        return ResponseEntity.ok(result);
    }


    // ------------------------------------------------
    // HELPER METHODS
    // ------------------------------------------------

    // Read a value from the incoming JSON
    private String value(Map<String, Object> data, String key) {

        Object result = data.get(key);

        return result == null ? "" : result.toString().trim();
    }


    // Convert incoming values into integers
    private int number(
            Map<String, Object> data,
            String key,
            Map<String, String> errors) {

        try {
            return Integer.parseInt(value(data, key));
        } catch (NumberFormatException e) {
            errors.put(key, "Enter a valid number.");
            return 0;
        }
    }


    // Return validation errors in the format expected by JavaScript
    private ResponseEntity<Map<String, Object>> validationError(
            Map<String, String> errors) {

        Map<String, Object> result = new LinkedHashMap<>();

        result.put("message", "Please correct the highlighted fields.");
        result.put("errors", errors);

        return ResponseEntity.badRequest().body(result);
    }


    // ------------------------------------------------
    // JAVA I/O + MULTITHREADING
    // ------------------------------------------------

    private void audit(String message) {

        auditExecutor.submit(() -> {

            try {

                Path folder = Paths.get("data");

                Files.createDirectories(folder);

                Path file = folder.resolve("audit.log");

                try (BufferedWriter writer = Files.newBufferedWriter(
                        file,
                        StandardOpenOption.CREATE,
                        StandardOpenOption.APPEND)) {

                    writer.write(
                            LocalDateTime.now() + " - " + message);

                    writer.newLine();
                }

            } catch (IOException e) {
                System.out.println("Audit log error: " + e.getMessage());
            }

        });
    }


    // Stop the background thread when application shuts down
    @PreDestroy
    public void stopExecutor() {
        auditExecutor.shutdown();
    }
}
