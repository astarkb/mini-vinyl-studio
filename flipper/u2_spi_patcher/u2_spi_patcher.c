#include <furi.h>
#include <furi_hal.h>
#include <gui/gui.h>
#include <input/input.h>
#include <storage/storage.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

#define PATCH_PATH     "/ext/u2_patch.bin"
#define DUMP_PATH      "/ext/u2_dump_original.bin"
#define DUMP_TMP_PATH  "/ext/u2_dump_original.bin.tmp"
#define DUMP_MODE_FLAG "/ext/u2_dump_mode.flag"
#define DUMP_DONE_FLAG "/ext/u2_dump_done.ok"

typedef enum {
    UiIdle = 0,
    UiPatching = 1,
    UiPatchDone = 2,
    UiError = 3,
    UiDumping = 4,
    UiDumpDone = 5,
} UiState;

typedef struct {
    FuriMutex* mutex;
    uint8_t state;
    uint8_t jedec[3];
    uint8_t sr1;
    uint8_t sr2;
    bool dump_focus;
    uint32_t cur_step;
    uint32_t total_steps;
    uint32_t skipped;
    uint32_t wrote;
    char status[48];
    volatile bool exit_req;
    volatile bool ok_req;
    volatile bool up_req;
    volatile bool down_req;
} AppState;

static void spi_tx_rx(const uint8_t* tx, size_t tx_len, uint8_t* rx, size_t rx_len) {
    furi_hal_spi_acquire(&furi_hal_spi_bus_handle_external);
    furi_hal_gpio_write(furi_hal_spi_bus_handle_external.cs, false);
    furi_hal_spi_bus_tx(&furi_hal_spi_bus_handle_external, (uint8_t*)tx, tx_len, 500);
    if(rx_len > 0 && rx != NULL) {
        furi_hal_spi_bus_rx(&furi_hal_spi_bus_handle_external, rx, rx_len, 500);
    }
    furi_hal_gpio_write(furi_hal_spi_bus_handle_external.cs, true);
    furi_hal_spi_release(&furi_hal_spi_bus_handle_external);
}

static uint8_t spi_read_sr1(void) {
    uint8_t cmd = 0x05;
    uint8_t sr = 0xFF;
    spi_tx_rx(&cmd, 1, &sr, 1);
    return sr;
}

static bool spi_wait_ready(uint32_t timeout_ms) {
    uint32_t t0 = furi_get_tick();
    uint32_t limit = furi_ms_to_ticks(timeout_ms);
    while((furi_get_tick() - t0) < limit) {
        if((spi_read_sr1() & 0x01) == 0) {
            return true;
        }
        furi_delay_ms(1);
    }
    return false;
}

static void spi_wren(void) {
    uint8_t cmd = 0x06;
    spi_tx_rx(&cmd, 1, NULL, 0);
}

static bool is_supported_jedec(const uint8_t id[3]) {
    if(id[0] == 0x00 || id[0] == 0xFF) return false;
    return (id[2] == 0x17 || id[2] == 0x18);
}

static uint32_t chip_size_from_jedec(const uint8_t id[3]) {
    if(id[2] == 0x18) return 16U * 1024U * 1024U;
    return 8U * 1024U * 1024U;
}

static void probe_all(AppState* st) {
    uint8_t wake = 0xAB;
    spi_tx_rx(&wake, 1, NULL, 0);
    furi_delay_ms(2);

    uint8_t cmd_id = 0x9F;
    uint8_t id[3] = {0, 0, 0};
    spi_tx_rx(&cmd_id, 1, id, 3);

    uint8_t sr1 = spi_read_sr1();
    uint8_t cmd_sr2 = 0x35;
    uint8_t sr2 = 0;
    spi_tx_rx(&cmd_sr2, 1, &sr2, 1);

    uint32_t patch_sectors = 0;
    Storage* storage = furi_record_open(RECORD_STORAGE);
    File* f = storage_file_alloc(storage);
    if(storage_file_open(f, PATCH_PATH, FSAM_READ, FSOM_OPEN_EXISTING)) {
        uint8_t hdr[8];
        if(storage_file_read(f, hdr, 8) == 8 && memcmp(hdr, "U2PT", 4) == 0) {
            memcpy(&patch_sectors, hdr + 4, 4);
        }
        storage_file_close(f);
    }
    storage_file_free(f);
    furi_record_close(RECORD_STORAGE);

    furi_mutex_acquire(st->mutex, FuriWaitForever);
    memcpy(st->jedec, id, 3);
    st->sr1 = sr1;
    st->sr2 = sr2;
    st->state = UiIdle;
    st->total_steps = patch_sectors;

    if(!is_supported_jedec(id)) {
        snprintf(st->status, sizeof(st->status), "Check clip! UP=Retry");
    } else if(st->dump_focus) {
        uint32_t mb = chip_size_from_jedec(id) / (1024U * 1024U);
        snprintf(st->status, sizeof(st->status), "OK=Read %luMB Backup", (unsigned long)mb);
    } else if(patch_sectors > 0) {
        snprintf(
            st->status, sizeof(st->status), "OK=Write %lu sectors", (unsigned long)patch_sectors);
    } else {
        snprintf(st->status, sizeof(st->status), "No patch! DN=Backup SD");
    }
    furi_mutex_release(st->mutex);
}

static void draw_cb(Canvas* canvas, void* ctx) {
    AppState* st = (AppState*)ctx;
    char line[48];

    furi_mutex_acquire(st->mutex, FuriWaitForever);
    canvas_clear(canvas);

    canvas_set_font(canvas, FontPrimary);
    canvas_draw_str(
        canvas, 2, 11, st->dump_focus ? "U2 SPI Chip Backup" : "U2 SPI Flash Patcher");

    canvas_set_font(canvas, FontSecondary);
    snprintf(
        line,
        sizeof(line),
        "ID:%02X %02X %02X SR:%02X %02X",
        st->jedec[0],
        st->jedec[1],
        st->jedec[2],
        st->sr1,
        st->sr2);
    canvas_draw_str(canvas, 2, 23, line);

    if(st->state == UiPatching || st->state == UiDumping) {
        if(st->state == UiPatching) {
            snprintf(
                line,
                sizeof(line),
                "Patch: %lu/%lu (wr:%lu sk:%lu)",
                (unsigned long)st->cur_step,
                (unsigned long)st->total_steps,
                (unsigned long)st->wrote,
                (unsigned long)st->skipped);
        } else {
            snprintf(
                line,
                sizeof(line),
                "Dump: %lu / %lu KB",
                (unsigned long)st->cur_step,
                (unsigned long)st->total_steps);
        }
        canvas_draw_str(canvas, 2, 37, line);
        canvas_draw_frame(canvas, 2, 42, 124, 10);
        if(st->total_steps > 0) {
            uint32_t w = (uint32_t)(((uint64_t)st->cur_step * 120ULL) / st->total_steps);
            if(w > 120) w = 120;
            canvas_draw_box(canvas, 4, 44, w, 6);
        }
        canvas_draw_str(canvas, 2, 62, "Hold clip steady... BACK=Stop");
    } else {
        canvas_draw_str(canvas, 2, 37, st->status);
        if(st->state == UiPatchDone) {
            snprintf(
                line,
                sizeof(line),
                "Wrote:%lu Skipped:%lu",
                (unsigned long)st->wrote,
                (unsigned long)st->skipped);
            canvas_draw_str(canvas, 2, 49, line);
        } else if(st->state == UiDumpDone) {
            canvas_draw_str(canvas, 2, 49, "Saved: u2_dump_original.bin");
        }
        if(st->dump_focus) {
            canvas_draw_str(canvas, 2, 62, "OK=Backup UP=Probe BACK=Exit");
        } else {
            canvas_draw_str(canvas, 2, 62, "UP=Probe DN=Backup BACK=Exit");
        }
    }

    furi_mutex_release(st->mutex);
}

static void input_cb(InputEvent* ev, void* ctx) {
    AppState* st = (AppState*)ctx;
    if(ev->type != InputTypeShort && ev->type != InputTypeRepeat) return;

    furi_mutex_acquire(st->mutex, FuriWaitForever);
    bool busy = (st->state == UiPatching || st->state == UiDumping);
    if(ev->key == InputKeyBack) {
        st->exit_req = true;
    } else if(!busy) {
        if(ev->key == InputKeyOk) {
            st->ok_req = true;
        } else if(ev->key == InputKeyUp) {
            st->up_req = true;
        } else if(ev->key == InputKeyDown) {
            st->down_req = true;
        }
    }
    furi_mutex_release(st->mutex);
}

static void set_error(AppState* st, ViewPort* vp, const char* msg) {
    furi_mutex_acquire(st->mutex, FuriWaitForever);
    st->state = UiError;
    snprintf(st->status, sizeof(st->status), "%s", msg);
    furi_mutex_release(st->mutex);
    view_port_update(vp);
}

static void run_dump(AppState* st, ViewPort* vp) {
    uint8_t wake = 0xAB;
    spi_tx_rx(&wake, 1, NULL, 0);
    furi_delay_ms(2);

    uint8_t cmd_id = 0x9F;
    uint8_t id[3] = {0, 0, 0};
    spi_tx_rx(&cmd_id, 1, id, 3);

    if(!is_supported_jedec(id)) {
        char msg[48];
        snprintf(msg, sizeof(msg), "Bad ID %02X%02X%02X", id[0], id[1], id[2]);
        set_error(st, vp, msg);
        return;
    }

    const uint32_t total_bytes = chip_size_from_jedec(id);
    const uint32_t total_kb = total_bytes / 1024U;
    const size_t buf_sz = 16384;
    uint8_t* buf = malloc(buf_sz);
    if(!buf) {
        set_error(st, vp, "Out of memory");
        return;
    }

    Storage* storage = furi_record_open(RECORD_STORAGE);
    storage_simply_remove(storage, DUMP_DONE_FLAG);
    storage_simply_remove(storage, DUMP_TMP_PATH);

    File* f = storage_file_alloc(storage);
    if(!storage_file_open(f, DUMP_TMP_PATH, FSAM_WRITE, FSOM_CREATE_ALWAYS)) {
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        free(buf);
        set_error(st, vp, "SD open error!");
        return;
    }

    furi_mutex_acquire(st->mutex, FuriWaitForever);
    memcpy(st->jedec, id, 3);
    st->state = UiDumping;
    st->cur_step = 0;
    st->total_steps = total_kb;
    st->exit_req = false;
    furi_mutex_release(st->mutex);
    view_port_update(vp);

    bool ok = true;
    char err_msg[48] = "Dump failed";

    for(uint32_t addr = 0; addr < total_bytes; addr += buf_sz) {
        if(st->exit_req) {
            st->exit_req = false;
            snprintf(err_msg, sizeof(err_msg), "Backup cancelled");
            ok = false;
            break;
        }

        // Read 4 x 4KB chunks over SPI into 16KB SD write buffer
        for(size_t sub = 0; sub < buf_sz; sub += 4096) {
            uint32_t a = addr + (uint32_t)sub;
            uint8_t rcmd[4] = {
                0x03,
                (uint8_t)(a >> 16),
                (uint8_t)(a >> 8),
                (uint8_t)(a & 0xFF),
            };
            spi_tx_rx(rcmd, 4, buf + sub, 4096);
        }

        // Periodically verify JEDEC ID so a slipped clip is caught immediately
        if(((addr + buf_sz) & 0x7FFFFU) == 0 || (addr + buf_sz) == total_bytes) {
            uint8_t chk[3] = {0, 0, 0};
            spi_tx_rx(&cmd_id, 1, chk, 3);
            if(memcmp(chk, id, 3) != 0) {
                snprintf(err_msg, sizeof(err_msg), "Clip slipped @ %luKB!", (unsigned long)(addr / 1024U));
                ok = false;
                break;
            }
        }

        if(storage_file_write(f, buf, buf_sz) != buf_sz) {
            snprintf(err_msg, sizeof(err_msg), "SD write full/err!");
            ok = false;
            break;
        }

        uint32_t done_kb = (addr + (uint32_t)buf_sz) / 1024U;
        if((done_kb & 63U) == 0 || done_kb == total_kb) {
            furi_mutex_acquire(st->mutex, FuriWaitForever);
            st->cur_step = done_kb;
            furi_mutex_release(st->mutex);
            view_port_update(vp);
        }
    }

    storage_file_close(f);
    storage_file_free(f);
    free(buf);

    if(!ok) {
        storage_simply_remove(storage, DUMP_TMP_PATH);
        furi_record_close(RECORD_STORAGE);
        set_error(st, vp, err_msg);
        return;
    }

    storage_simply_remove(storage, DUMP_PATH);
    if(storage_common_rename(storage, DUMP_TMP_PATH, DUMP_PATH) != FSE_OK) {
        storage_simply_remove(storage, DUMP_TMP_PATH);
        furi_record_close(RECORD_STORAGE);
        set_error(st, vp, "SD rename error!");
        return;
    }

    // Write completion marker so Web Serial knows the 8MB dump is closed and ready
    File* done_f = storage_file_alloc(storage);
    if(storage_file_open(done_f, DUMP_DONE_FLAG, FSAM_WRITE, FSOM_CREATE_ALWAYS)) {
        storage_file_write(done_f, "OK\n", 3);
        storage_file_close(done_f);
    }
    storage_file_free(done_f);
    furi_record_close(RECORD_STORAGE);

    furi_mutex_acquire(st->mutex, FuriWaitForever);
    st->state = UiDumpDone;
    snprintf(st->status, sizeof(st->status), "BACKUP SAVED OK!");
    furi_mutex_release(st->mutex);
    view_port_update(vp);
}

static void run_patch(AppState* st, ViewPort* vp) {
    Storage* storage = furi_record_open(RECORD_STORAGE);
    File* f = storage_file_alloc(storage);
    uint8_t* patch_sec = malloc(4096);
    uint8_t* cur_sec = malloc(4096);

    if(!patch_sec || !cur_sec) {
        if(patch_sec) free(patch_sec);
        if(cur_sec) free(cur_sec);
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        set_error(st, vp, "Out of memory");
        return;
    }

    uint8_t wake = 0xAB;
    spi_tx_rx(&wake, 1, NULL, 0);
    furi_delay_ms(2);

    uint8_t cmd_id = 0x9F;
    uint8_t id[3] = {0, 0, 0};
    spi_tx_rx(&cmd_id, 1, id, 3);
    if(!is_supported_jedec(id)) {
        char msg[48];
        snprintf(msg, sizeof(msg), "Bad ID %02X%02X%02X", id[0], id[1], id[2]);
        set_error(st, vp, msg);
        free(patch_sec);
        free(cur_sec);
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        return;
    }

    // Clear block-protect bits if set
    if(spi_read_sr1() & 0x7C) {
        spi_wren();
        uint8_t wrsr[2] = {0x01, 0x00};
        spi_tx_rx(wrsr, 2, NULL, 0);
        spi_wait_ready(200);
    }

    if(!storage_file_open(f, PATCH_PATH, FSAM_READ, FSOM_OPEN_EXISTING)) {
        set_error(st, vp, "Cannot open patch file");
        free(patch_sec);
        free(cur_sec);
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        return;
    }

    uint8_t hdr[8];
    if(storage_file_read(f, hdr, 8) != 8 || memcmp(hdr, "U2PT", 4) != 0) {
        storage_file_close(f);
        set_error(st, vp, "Bad patch header");
        free(patch_sec);
        free(cur_sec);
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        return;
    }

    uint32_t nsec = 0;
    memcpy(&nsec, hdr + 4, 4);

    furi_mutex_acquire(st->mutex, FuriWaitForever);
    st->state = UiPatching;
    st->total_steps = nsec;
    st->cur_step = 0;
    st->skipped = 0;
    st->wrote = 0;
    st->exit_req = false;
    furi_mutex_release(st->mutex);
    view_port_update(vp);

    char err_msg[48] = "";
    bool ok = true;

    for(uint32_t s = 0; s < nsec; s++) {
        if(st->exit_req) {
            st->exit_req = false;
            snprintf(err_msg, sizeof(err_msg), "Aborted @ sec %lu", (unsigned long)s);
            ok = false;
            break;
        }

        uint32_t addr = 0;
        if(storage_file_read(f, &addr, 4) != 4 || storage_file_read(f, patch_sec, 4096) != 4096) {
            snprintf(err_msg, sizeof(err_msg), "Patch EOF @ sec %lu", (unsigned long)s);
            ok = false;
            break;
        }

        uint8_t rcmd[4] = {
            0x03, (uint8_t)(addr >> 16), (uint8_t)(addr >> 8), (uint8_t)(addr & 0xFF)};
        spi_tx_rx(rcmd, 4, cur_sec, 4096);

        if(memcmp(cur_sec, patch_sec, 4096) == 0) {
            furi_mutex_acquire(st->mutex, FuriWaitForever);
            st->skipped++;
            st->cur_step = s + 1;
            furi_mutex_release(st->mutex);
            view_port_update(vp);
            continue;
        }

        spi_wren();
        uint8_t ecmd[4] = {
            0x20, (uint8_t)(addr >> 16), (uint8_t)(addr >> 8), (uint8_t)(addr & 0xFF)};
        spi_tx_rx(ecmd, 4, NULL, 0);
        if(!spi_wait_ready(2000)) {
            snprintf(err_msg, sizeof(err_msg), "Erase timeout @ %06lX", (unsigned long)addr);
            ok = false;
            break;
        }

        for(uint32_t p = 0; p < 4096; p += 256) {
            uint32_t paddr = addr + p;
            spi_wren();
            uint8_t pcmd[4] = {
                0x02, (uint8_t)(paddr >> 16), (uint8_t)(paddr >> 8), (uint8_t)(paddr & 0xFF)};
            furi_hal_spi_acquire(&furi_hal_spi_bus_handle_external);
            furi_hal_gpio_write(furi_hal_spi_bus_handle_external.cs, false);
            furi_hal_spi_bus_tx(&furi_hal_spi_bus_handle_external, pcmd, 4, 500);
            furi_hal_spi_bus_tx(&furi_hal_spi_bus_handle_external, patch_sec + p, 256, 500);
            furi_hal_gpio_write(furi_hal_spi_bus_handle_external.cs, true);
            furi_hal_spi_release(&furi_hal_spi_bus_handle_external);

            if(!spi_wait_ready(200)) {
                snprintf(err_msg, sizeof(err_msg), "Prog timeout @ %06lX", (unsigned long)paddr);
                ok = false;
                break;
            }
        }
        if(!ok) break;

        spi_tx_rx(rcmd, 4, cur_sec, 4096);
        if(memcmp(cur_sec, patch_sec, 4096) != 0) {
            snprintf(err_msg, sizeof(err_msg), "Verify FAIL @ %06lX", (unsigned long)addr);
            ok = false;
            break;
        }

        furi_mutex_acquire(st->mutex, FuriWaitForever);
        st->wrote++;
        st->cur_step = s + 1;
        furi_mutex_release(st->mutex);
        view_port_update(vp);
    }

    storage_file_close(f);
    free(patch_sec);
    free(cur_sec);
    storage_file_free(f);
    furi_record_close(RECORD_STORAGE);

    if(!ok) {
        set_error(st, vp, err_msg);
        return;
    }

    furi_mutex_acquire(st->mutex, FuriWaitForever);
    st->state = UiPatchDone;
    snprintf(st->status, sizeof(st->status), "PATCH VERIFIED OK!");
    furi_mutex_release(st->mutex);
    view_port_update(vp);
}

int32_t spi_patcher_app(void* p) {
    UNUSED(p);
    AppState* st = malloc(sizeof(AppState));
    memset(st, 0, sizeof(AppState));
    st->mutex = furi_mutex_alloc(FuriMutexTypeNormal);
    snprintf(st->status, sizeof(st->status), "Probing...");

    // Check if launched in Chip Backup mode by Mini Vinyl Studio Web Serial
    Storage* storage = furi_record_open(RECORD_STORAGE);
    if(storage_common_stat(storage, DUMP_MODE_FLAG, NULL) == FSE_OK) {
        st->dump_focus = true;
        storage_simply_remove(storage, DUMP_MODE_FLAG);
    }
    furi_record_close(RECORD_STORAGE);

    furi_hal_spi_bus_handle_init(&furi_hal_spi_bus_handle_external);
    furi_hal_gpio_write(furi_hal_spi_bus_handle_external.cs, true);

    ViewPort* vp = view_port_alloc();
    view_port_draw_callback_set(vp, draw_cb, st);
    view_port_input_callback_set(vp, input_cb, st);

    Gui* gui = furi_record_open(RECORD_GUI);
    gui_add_view_port(gui, vp, GuiLayerFullscreen);

    probe_all(st);
    view_port_update(vp);

    while(true) {
        furi_mutex_acquire(st->mutex, FuriWaitForever);
        bool do_exit = st->exit_req;
        bool do_ok = st->ok_req;
        bool do_up = st->up_req;
        bool do_down = st->down_req;
        bool dump_focus = st->dump_focus;
        st->ok_req = false;
        st->up_req = false;
        st->down_req = false;
        furi_mutex_release(st->mutex);

        if(do_exit) break;

        if(do_up) {
            probe_all(st);
            view_port_update(vp);
        } else if(do_down) {
            run_dump(st, vp);
        } else if(do_ok) {
            if(dump_focus) {
                run_dump(st, vp);
            } else {
                run_patch(st, vp);
            }
        }

        furi_delay_ms(50);
    }

    gui_remove_view_port(gui, vp);
    view_port_free(vp);
    furi_record_close(RECORD_GUI);

    furi_hal_spi_bus_handle_deinit(&furi_hal_spi_bus_handle_external);
    furi_mutex_free(st->mutex);
    free(st);
    return 0;
}
