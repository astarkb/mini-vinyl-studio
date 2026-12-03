// Mini Brands Writer: pick a factory or custom song from the list, then hold a tag to the Flipper.
// Loads custom songs (#46+) dynamically from /ext/apps_data/mini_brands_vinyl/songs.txt if present,
// while always including all 45 factory songs (#1-#45) by default.
#include <furi.h>
#include <gui/gui.h>
#include <gui/elements.h>
#include <gui/view_dispatcher.h>
#include <gui/modules/submenu.h>
#include <notification/notification_messages.h>
#include <nfc/nfc.h>
#include <nfc/protocols/mf_ultralight/mf_ultralight_poller_sync.h>
#include <storage/storage.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

#include "songs.h"

#define SONG_PAGE       7
#define CFG0_PAGE       41 // NTAG213: byte 3 is AUTH0 (first password-protected page)
#define MAX_NFC_SONG    251
#define SONGS_TXT_PATH  "/ext/apps_data/mini_brands_vinyl/songs.txt"
#define LABEL_STR_LEN   56

typedef enum {
    ViewIdList,
    ViewIdWrite,
} ViewId;

typedef enum {
    StatusWaiting,
    StatusWritten,
    StatusAlready,
    StatusConfirmReal, // real disc found, waiting for OK / Back
    StatusCancelled,
    StatusLocked,
    StatusNotDisc,
    StatusFailed,
} Status;

typedef struct {
    char artist[40];
    char title[48];
    char badge[16];
} CustomSongEntry;

typedef struct App App;

typedef struct {
    App* app;
    uint8_t number; // song to write
    uint8_t current; // song currently on the tag (for the warning)
    Status status;
} WriteModel;

struct App {
    Gui* gui;
    ViewDispatcher* view_dispatcher;
    Submenu* submenu;
    View* write_view;
    NotificationApp* notifications;
    Nfc* nfc;
    FuriThread* worker;
    volatile bool worker_running;
    volatile bool confirming;
    volatile bool confirm_ok;
    volatile bool confirm_cancel;
    uint8_t number;
    uint8_t max_song;
    CustomSongEntry* custom_entries; // indexed by (song_num - 46), length (max_song - 45)
    char (*labels)[LABEL_STR_LEN];
};

typedef struct {
    uint8_t uid[7];
    uint8_t current;
    bool real_disc;
} TagInfo;

static const Song fallback_custom_song = {"Custom", "Custom slot", "Custom"};

static void get_song_meta(
    const App* app,
    uint8_t n,
    const char** artist,
    const char** title,
    const char** rarity) {
    if(n >= 1 && n <= SONG_COUNT) {
        *artist = songs[n].artist;
        *title = songs[n].title;
        *rarity = songs[n].rarity;
        return;
    }
    if(app && app->custom_entries && n > SONG_COUNT && n <= app->max_song) {
        const CustomSongEntry* ce = &app->custom_entries[n - SONG_COUNT - 1];
        if(ce->title[0] != '\0') {
            *artist = ce->artist;
            *title = ce->title;
            *rarity = ce->badge[0] ? ce->badge : "Custom";
            return;
        }
    }
    *artist = fallback_custom_song.artist;
    *title = n > SONG_COUNT ? fallback_custom_song.title : "Unknown song";
    *rarity = fallback_custom_song.rarity;
}

static const char* get_song_title(const App* app, uint8_t n) {
    const char *artist, *title, *rarity;
    get_song_meta(app, n, &artist, &title, &rarity);
    return title;
}

static void copy_trimmed(char* dst, size_t dst_sz, const char* src, size_t len) {
    while(len > 0 && (*src == ' ' || *src == '\r' || *src == '\n')) {
        src++;
        len--;
    }
    while(len > 0 && (src[len - 1] == ' ' || src[len - 1] == '\r' || src[len - 1] == '\n')) {
        len--;
    }
    if(len >= dst_sz) len = dst_sz - 1;
    memcpy(dst, src, len);
    dst[len] = '\0';
}

static void load_custom_songs(App* app) {
    app->max_song = SONG_COUNT;
    app->custom_entries = NULL;

    Storage* storage = furi_record_open(RECORD_STORAGE);
    File* f = storage_file_alloc(storage);
    if(!storage_file_open(f, SONGS_TXT_PATH, FSAM_READ, FSOM_OPEN_EXISTING)) {
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        return;
    }

    uint64_t fsize = storage_file_size(f);
    if(fsize == 0 || fsize > 24576) {
        storage_file_close(f);
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        return;
    }

    char* raw = malloc((size_t)fsize + 1);
    if(!raw) {
        storage_file_close(f);
        storage_file_free(f);
        furi_record_close(RECORD_STORAGE);
        return;
    }

    size_t rd = storage_file_read(f, raw, (size_t)fsize);
    raw[rd] = '\0';
    storage_file_close(f);
    storage_file_free(f);
    furi_record_close(RECORD_STORAGE);

    // First pass: find highest custom song number (> 45, <= 251)
    uint8_t highest = SONG_COUNT;
    char* cur = raw;
    while(*cur) {
        char* nl = strchr(cur, '\n');
        size_t line_len = nl ? (size_t)(nl - cur) : strlen(cur);
        if(line_len > 0 && cur[0] != '#') {
            long num = strtol(cur, NULL, 10);
            if(num > SONG_COUNT && num <= MAX_NFC_SONG && (uint8_t)num > highest) {
                highest = (uint8_t)num;
            }
        }
        if(!nl) break;
        cur = nl + 1;
    }

    if(highest > SONG_COUNT) {
        size_t count = (size_t)(highest - SONG_COUNT);
        app->custom_entries = malloc(count * sizeof(CustomSongEntry));
        if(app->custom_entries) {
            memset(app->custom_entries, 0, count * sizeof(CustomSongEntry));
            app->max_song = highest;

            // Second pass: populate custom song entries (<num>\t<artist>\t<title>[\t<badge>])
            cur = raw;
            while(*cur) {
                char* nl = strchr(cur, '\n');
                size_t line_len = nl ? (size_t)(nl - cur) : strlen(cur);
                if(line_len > 0 && cur[0] != '#') {
                    char* endp = NULL;
                    long num = strtol(cur, &endp, 10);
                    if(num > SONG_COUNT && num <= highest && endp && *endp == '\t') {
                        const char* f1 = endp + 1;
                        const char* line_end = cur + line_len;
                        const char* t1 = memchr(f1, '\t', (size_t)(line_end - f1));
                        CustomSongEntry* ce = &app->custom_entries[num - SONG_COUNT - 1];
                        if(t1) {
                            copy_trimmed(ce->artist, sizeof(ce->artist), f1, (size_t)(t1 - f1));
                            const char* f2 = t1 + 1;
                            const char* t2 = memchr(f2, '\t', (size_t)(line_end - f2));
                            if(t2) {
                                copy_trimmed(ce->title, sizeof(ce->title), f2, (size_t)(t2 - f2));
                                copy_trimmed(
                                    ce->badge,
                                    sizeof(ce->badge),
                                    t2 + 1,
                                    (size_t)(line_end - (t2 + 1)));
                            } else {
                                copy_trimmed(
                                    ce->title, sizeof(ce->title), f2, (size_t)(line_end - f2));
                                snprintf(ce->badge, sizeof(ce->badge), "Custom");
                            }
                        } else {
                            copy_trimmed(
                                ce->title, sizeof(ce->title), f1, (size_t)(line_end - f1));
                            snprintf(ce->badge, sizeof(ce->badge), "Custom");
                        }
                    }
                }
                if(!nl) break;
                cur = nl + 1;
            }
        }
    }

    free(raw);
}

// ---------- Write screen ----------

static void draw_warning(Canvas* canvas, WriteModel* model) {
    char buf[80];
    canvas_set_font(canvas, FontPrimary);
    canvas_draw_str_aligned(canvas, 64, 0, AlignCenter, AlignTop, "! REAL DISC !");
    canvas_draw_line(canvas, 0, 11, 127, 11);
    canvas_set_font(canvas, FontSecondary);
    snprintf(
        buf,
        sizeof(buf),
        "Now: #%u %s",
        model->current,
        get_song_title(model->app, model->current));
    canvas_draw_str(canvas, 0, 21, buf);
    snprintf(
        buf, sizeof(buf), "New: #%u %s", model->number, get_song_title(model->app, model->number));
    canvas_draw_str(canvas, 0, 31, buf);
    canvas_draw_str(canvas, 0, 41, "This changes the real disc.");
    canvas_draw_str(canvas, 0, 50, "Keep it on the Flipper.");
    elements_button_left(canvas, "Cancel");
    elements_button_right(canvas, "Write");
}

static void write_draw(Canvas* canvas, void* model_ptr) {
    WriteModel* model = model_ptr;
    canvas_clear(canvas);
    if(model->status == StatusConfirmReal) {
        draw_warning(canvas, model);
        return;
    }

    const char *artist = "", *title = "", *rarity = "";
    get_song_meta(model->app, model->number, &artist, &title, &rarity);

    char buf[96];
    canvas_set_font(canvas, FontPrimary);
    snprintf(buf, sizeof(buf), "Song #%u", model->number);
    canvas_draw_str(canvas, 0, 10, buf);
    canvas_set_font(canvas, FontSecondary);
    canvas_draw_str_aligned(canvas, 128, 2, AlignRight, AlignTop, rarity);
    canvas_draw_line(canvas, 0, 13, 127, 13);
    snprintf(buf, sizeof(buf), "\e#%s\e#", title);
    elements_text_box(canvas, 0, 15, 128, 22, AlignLeft, AlignTop, buf, true);
    canvas_set_font(canvas, FontSecondary);
    canvas_draw_str(canvas, 0, 45, artist);

    const char* msg = "";
    switch(model->status) {
    case StatusWaiting:
        msg = "Hold the tag or disc to back";
        break;
    case StatusWritten:
        msg = "Written! Ready to play";
        break;
    case StatusAlready:
        msg = "Already has this song";
        break;
    case StatusCancelled:
        msg = "Cancelled: disc not changed";
        break;
    case StatusLocked:
        msg = "Disc is write-protected";
        break;
    case StatusNotDisc:
        msg = "Not a Mini Brands tag";
        break;
    case StatusFailed:
        msg = "Write failed, try again";
        break;
    case StatusConfirmReal:
        break;
    }
    canvas_draw_line(canvas, 0, 50, 127, 50);
    if(model->status == StatusWritten || model->status == StatusAlready) {
        canvas_set_font(canvas, FontPrimary);
    }
    canvas_draw_str_aligned(canvas, 64, 53, AlignCenter, AlignTop, msg);
}

static void set_status(App* app, Status status, uint8_t current) {
    with_view_model(
        app->write_view,
        WriteModel * m,
        {
            m->status = status;
            m->current = current;
        },
        true);
}

// ---------- NFC ----------

static Status inspect_tag(App* app, TagInfo* info, bool* writable) {
    Nfc* nfc = app->nfc;
    MfUltralightPage p0, p1, p2, p7;
    *writable = false;
    if(mf_ultralight_poller_sync_read_page(nfc, 0, &p0) != MfUltralightErrorNone)
        return StatusWaiting;
    if(mf_ultralight_poller_sync_read_page(nfc, 1, &p1) != MfUltralightErrorNone)
        return StatusWaiting;
    if(mf_ultralight_poller_sync_read_page(nfc, 2, &p2) != MfUltralightErrorNone)
        return StatusWaiting;
    if(mf_ultralight_poller_sync_read_page(nfc, SONG_PAGE, &p7) != MfUltralightErrorNone)
        return StatusWaiting;
    memcpy(info->uid, p0.data, 3);
    memcpy(info->uid + 3, p1.data, 4);
    info->current = p7.data[3];

    // Disc-style ID ends 41 89 (page 1 bytes 2 and 3)
    if(p1.data[2] != 0x41 || p1.data[3] != 0x89) return StatusNotDisc;

    MfUltralightSignature sig;
    if(mf_ultralight_poller_sync_read_signature(nfc, &sig) != MfUltralightErrorNone)
        return StatusWaiting;
    bool any = false;
    for(size_t i = 0; i < sizeof(sig.data); i++)
        if(sig.data[i]) any = true;
    info->real_disc = !any;

    if(p7.data[0] == 0 && p7.data[1] == 0 && p7.data[2] == 0 && p7.data[3] == app->number)
        return StatusAlready;

    // Page 7 lock bit (static lock byte 0, bit 7)
    if(p2.data[2] & 0x80) return StatusLocked;
    // Password protection: AUTH0 <= 7 means page 7 needs a password to write
    MfUltralightPage cfg;
    if(mf_ultralight_poller_sync_read_page(nfc, CFG0_PAGE, &cfg) == MfUltralightErrorNone &&
       cfg.data[3] <= SONG_PAGE)
        return StatusLocked;

    *writable = true;
    return StatusWaiting;
}

static Status write_song(App* app) {
    MfUltralightPage data = {.data = {0, 0, 0, app->number}};
    if(mf_ultralight_poller_sync_write_page(app->nfc, SONG_PAGE, &data) != MfUltralightErrorNone)
        return StatusFailed;
    MfUltralightPage check;
    if(mf_ultralight_poller_sync_read_page(app->nfc, SONG_PAGE, &check) != MfUltralightErrorNone)
        return StatusFailed;
    return memcmp(check.data, data.data, 4) == 0 ? StatusWritten : StatusFailed;
}

static void report(App* app, Status st, uint8_t current) {
    set_status(app, st, current);
    const NotificationSequence* seq = &sequence_error;
    if(st == StatusWritten || st == StatusAlready) seq = &sequence_success;
    if(st == StatusConfirmReal || st == StatusCancelled) seq = &sequence_single_vibro;
    notification_message(app->notifications, seq);
}

static int32_t worker_thread(void* ctx) {
    App* app = ctx;
    bool done = false;
    int missing = 0;
    TagInfo pending = {0};

    while(app->worker_running) {
        if(app->confirming) {
            if(app->confirm_cancel) {
                app->confirming = false;
                report(app, StatusCancelled, pending.current);
                done = true;
                missing = 0;
            } else if(app->confirm_ok) {
                app->confirming = false;
                TagInfo now;
                bool writable;
                Status st = inspect_tag(app, &now, &writable);
                if(st == StatusAlready) {
                    report(app, StatusAlready, now.current);
                } else if(!writable || memcmp(now.uid, pending.uid, 7) != 0) {
                    report(app, StatusFailed, pending.current);
                } else {
                    report(app, write_song(app), now.current);
                }
                done = true;
                missing = 0;
            }
        } else if(done) {
            MfUltralightPage p;
            bool present = mf_ultralight_poller_sync_read_page(app->nfc, 0, &p) ==
                           MfUltralightErrorNone;
            missing = present ? 0 : missing + 1;
            if(missing >= 3) {
                done = false;
                set_status(app, StatusWaiting, 0);
            }
        } else {
            TagInfo info;
            bool writable;
            Status st = inspect_tag(app, &info, &writable);
            if(writable && info.real_disc) {
                pending = info;
                app->confirm_ok = false;
                app->confirm_cancel = false;
                app->confirming = true;
                report(app, StatusConfirmReal, info.current);
            } else if(writable) {
                st = write_song(app);
                report(app, st, info.current);
                if(st != StatusFailed) done = true;
                missing = 0;
            } else if(st != StatusWaiting) {
                report(app, st, info.current);
                done = true;
                missing = 0;
            }
        }
        furi_delay_ms(app->confirming ? 50 : 250);
    }
    return 0;
}

static void worker_start(App* app) {
    app->confirming = false;
    app->confirm_ok = false;
    app->confirm_cancel = false;
    app->worker_running = true;
    app->worker = furi_thread_alloc_ex("SongWriter", 2048, worker_thread, app);
    furi_thread_start(app->worker);
}

static void worker_stop(App* app) {
    if(!app->worker) return;
    app->worker_running = false;
    furi_thread_join(app->worker);
    furi_thread_free(app->worker);
    app->worker = NULL;
}

static bool write_input(InputEvent* event, void* ctx) {
    App* app = ctx;
    bool press = event->type == InputTypeShort;

    if(app->confirming) {
        if(press && (event->key == InputKeyRight || event->key == InputKeyOk)) {
            app->confirm_ok = true;
        } else if(press && (event->key == InputKeyLeft || event->key == InputKeyBack)) {
            app->confirm_cancel = true;
        }
        return true;
    }

    if(press && event->key == InputKeyBack) {
        worker_stop(app);
        view_dispatcher_switch_to_view(app->view_dispatcher, ViewIdList);
        return true;
    }
    if((press || event->type == InputTypeRepeat) &&
       (event->key == InputKeyLeft || event->key == InputKeyRight)) {
        int n = (int)app->number + (event->key == InputKeyRight ? 1 : -1);
        if(n < 1) n = app->max_song;
        if(n > app->max_song) n = 1;
        worker_stop(app);
        app->number = (uint8_t)n;
        with_view_model(
            app->write_view,
            WriteModel * m,
            {
                m->app = app;
                m->number = (uint8_t)n;
                m->status = StatusWaiting;
            },
            true);
        submenu_set_selected_item(app->submenu, (uint32_t)n);
        worker_start(app);
        return true;
    }
    return false;
}

// ---------- Song list ----------

static void list_callback(void* ctx, uint32_t index) {
    App* app = ctx;
    app->number = (uint8_t)index;
    with_view_model(
        app->write_view,
        WriteModel * m,
        {
            m->app = app;
            m->number = (uint8_t)index;
            m->status = StatusWaiting;
        },
        true);
    view_dispatcher_switch_to_view(app->view_dispatcher, ViewIdWrite);
    worker_start(app);
}

static bool navigation_callback(void* ctx) {
    UNUSED(ctx);
    return false;
}

int32_t song_writer_app(void* p) {
    UNUSED(p);
    App* app = malloc(sizeof(App));
    memset(app, 0, sizeof(App));
    app->number = 1;
    load_custom_songs(app);

    app->labels = malloc(((size_t)app->max_song + 1) * sizeof(*app->labels));
    memset(app->labels, 0, ((size_t)app->max_song + 1) * sizeof(*app->labels));

    app->gui = furi_record_open(RECORD_GUI);
    app->notifications = furi_record_open(RECORD_NOTIFICATION);
    app->nfc = nfc_alloc();

    app->view_dispatcher = view_dispatcher_alloc();
    view_dispatcher_set_event_callback_context(app->view_dispatcher, app);
    view_dispatcher_set_navigation_event_callback(app->view_dispatcher, navigation_callback);
    view_dispatcher_attach_to_gui(app->view_dispatcher, app->gui, ViewDispatcherTypeFullscreen);

    app->submenu = submenu_alloc();
    submenu_set_header(app->submenu, "Pick a song to write");
    for(uint32_t i = 1; i <= app->max_song; i++) {
        snprintf(
            app->labels[i],
            sizeof(app->labels[i]),
            "%lu %s",
            (unsigned long)i,
            get_song_title(app, (uint8_t)i));
        submenu_add_item(app->submenu, app->labels[i], i, list_callback, app);
    }
    view_dispatcher_add_view(app->view_dispatcher, ViewIdList, submenu_get_view(app->submenu));

    app->write_view = view_alloc();
    view_set_context(app->write_view, app);
    view_allocate_model(app->write_view, ViewModelTypeLocking, sizeof(WriteModel));
    with_view_model(
        app->write_view,
        WriteModel * m,
        {
            m->app = app;
            m->number = 1;
            m->status = StatusWaiting;
        },
        false);
    view_set_draw_callback(app->write_view, write_draw);
    view_set_input_callback(app->write_view, write_input);
    view_dispatcher_add_view(app->view_dispatcher, ViewIdWrite, app->write_view);

    view_dispatcher_switch_to_view(app->view_dispatcher, ViewIdList);
    view_dispatcher_run(app->view_dispatcher);

    worker_stop(app);
    view_dispatcher_remove_view(app->view_dispatcher, ViewIdList);
    view_dispatcher_remove_view(app->view_dispatcher, ViewIdWrite);
    submenu_free(app->submenu);
    view_free(app->write_view);
    view_dispatcher_free(app->view_dispatcher);
    nfc_free(app->nfc);
    furi_record_close(RECORD_NOTIFICATION);
    furi_record_close(RECORD_GUI);
    if(app->labels) free(app->labels);
    if(app->custom_entries) free(app->custom_entries);
    free(app);
    return 0;
}
