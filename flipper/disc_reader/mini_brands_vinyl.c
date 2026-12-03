// Mini Brands Reader: hold a Zuru Mini Brands vinyl disc or custom tag to the Flipper to see its song.
// Supports all 45 factory songs (#1-#45) built-in plus custom songs (#46+) loaded from
// /ext/apps_data/mini_brands_vinyl/songs.txt when synced from Mini Vinyl Studio.
#include <furi.h>
#include <gui/gui.h>
#include <gui/elements.h>
#include <input/input.h>
#include <notification/notification_messages.h>
#include <nfc/nfc.h>
#include <nfc/protocols/mf_ultralight/mf_ultralight_poller_sync.h>
#include <storage/storage.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

#include "songs.h"

#define MAX_NFC_SONG   251
#define SONGS_TXT_PATH "/ext/apps_data/mini_brands_vinyl/songs.txt"

typedef enum {
    StateWaiting,
    StateSong,
    StateUnknownSong,
    StateNotDisc,
} State;

typedef struct {
    char artist[40];
    char title[48];
    char badge[16];
} CustomSongEntry;

typedef struct {
    FuriMutex* mutex;
    State state;
    uint8_t uid[7];
    uint8_t number;
    uint8_t max_song;
    CustomSongEntry* custom_entries;
} App;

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

static bool lookup_song(
    const App* app,
    uint8_t n,
    const char** artist,
    const char** title,
    const char** rarity) {
    if(n >= 1 && n <= SONG_COUNT) {
        *artist = songs[n].artist;
        *title = songs[n].title;
        *rarity = songs[n].rarity;
        return true;
    }
    if(app->custom_entries && n > SONG_COUNT && n <= app->max_song) {
        const CustomSongEntry* ce = &app->custom_entries[n - SONG_COUNT - 1];
        if(ce->title[0] != '\0') {
            *artist = ce->artist;
            *title = ce->title;
            *rarity = ce->badge[0] ? ce->badge : "Custom";
            return true;
        }
    }
    return false;
}

static void draw_callback(Canvas* canvas, void* ctx) {
    App* app = ctx;
    furi_mutex_acquire(app->mutex, FuriWaitForever);
    canvas_clear(canvas);
    char buf[96];

    switch(app->state) {
    case StateWaiting:
        canvas_set_font(canvas, FontPrimary);
        canvas_draw_str_aligned(canvas, 64, 4, AlignCenter, AlignTop, "Mini Brands Reader");
        canvas_set_font(canvas, FontSecondary);
        canvas_draw_str_aligned(canvas, 64, 26, AlignCenter, AlignTop, "Hold a disc or tag to");
        canvas_draw_str_aligned(canvas, 64, 37, AlignCenter, AlignTop, "the back of the Flipper");
        break;

    case StateSong: {
        const char *artist = "", *title = "", *rarity = "";
        lookup_song(app, app->number, &artist, &title, &rarity);
        canvas_set_font(canvas, FontPrimary);
        snprintf(buf, sizeof(buf), "Song #%u", app->number);
        canvas_draw_str(canvas, 0, 10, buf);
        canvas_set_font(canvas, FontSecondary);
        canvas_draw_str_aligned(canvas, 128, 2, AlignRight, AlignTop, rarity);
        canvas_draw_line(canvas, 0, 13, 127, 13);
        snprintf(buf, sizeof(buf), "\e#%s\e#", title);
        elements_text_box(canvas, 0, 16, 128, 34, AlignLeft, AlignTop, buf, true);
        canvas_set_font(canvas, FontSecondary);
        canvas_draw_str(canvas, 0, 62, artist);
        break;
    }

    case StateUnknownSong:
        canvas_set_font(canvas, FontPrimary);
        snprintf(buf, sizeof(buf), "Song #%u (0x%02X)", app->number, app->number);
        canvas_draw_str_aligned(canvas, 64, 14, AlignCenter, AlignTop, buf);
        canvas_set_font(canvas, FontSecondary);
        canvas_draw_str_aligned(
            canvas,
            64,
            32,
            AlignCenter,
            AlignTop,
            app->number > SONG_COUNT ? "Custom song slot" : "Not in the song list");
        break;

    case StateNotDisc:
        canvas_set_font(canvas, FontPrimary);
        canvas_draw_str_aligned(canvas, 64, 14, AlignCenter, AlignTop, "Not a vinyl disc");
        canvas_set_font(canvas, FontSecondary);
        snprintf(
            buf,
            sizeof(buf),
            "%02X%02X%02X%02X%02X%02X%02X",
            app->uid[0],
            app->uid[1],
            app->uid[2],
            app->uid[3],
            app->uid[4],
            app->uid[5],
            app->uid[6]);
        canvas_draw_str_aligned(canvas, 64, 32, AlignCenter, AlignTop, buf);
        break;
    }

    furi_mutex_release(app->mutex);
}

static void input_callback(InputEvent* event, void* ctx) {
    FuriMessageQueue* queue = ctx;
    furi_message_queue_put(queue, event, FuriWaitForever);
}

static bool read_disc(Nfc* nfc, uint8_t uid[7], uint8_t* number) {
    MfUltralightPage p0, p1, p7;
    if(mf_ultralight_poller_sync_read_page(nfc, 0, &p0) != MfUltralightErrorNone) return false;
    if(mf_ultralight_poller_sync_read_page(nfc, 1, &p1) != MfUltralightErrorNone) return false;
    if(mf_ultralight_poller_sync_read_page(nfc, 7, &p7) != MfUltralightErrorNone) return false;
    memcpy(uid, p0.data, 3);
    memcpy(uid + 3, p1.data, 4);
    *number = p7.data[3];
    return true;
}

int32_t mini_brands_vinyl_app(void* p) {
    UNUSED(p);
    App app = {.mutex = furi_mutex_alloc(FuriMutexTypeNormal), .state = StateWaiting};
    load_custom_songs(&app);

    FuriMessageQueue* queue = furi_message_queue_alloc(8, sizeof(InputEvent));

    ViewPort* view_port = view_port_alloc();
    view_port_draw_callback_set(view_port, draw_callback, &app);
    view_port_input_callback_set(view_port, input_callback, queue);
    Gui* gui = furi_record_open(RECORD_GUI);
    gui_add_view_port(gui, view_port, GuiLayerFullscreen);
    NotificationApp* notifications = furi_record_open(RECORD_NOTIFICATION);

    Nfc* nfc = nfc_alloc();
    uint8_t last_uid[7] = {0};
    uint8_t last_number = 0;
    bool running = true;

    while(running) {
        InputEvent event;
        if(furi_message_queue_get(queue, &event, 250) == FuriStatusOk) {
            if(event.type == InputTypeShort && event.key == InputKeyBack) running = false;
            continue;
        }

        uint8_t uid[7];
        uint8_t number;
        if(!read_disc(nfc, uid, &number)) continue;

        if(memcmp(uid, last_uid, 7) == 0 && number == last_number) continue;
        memcpy(last_uid, uid, 7);
        last_number = number;

        const char *a, *t, *r;
        furi_mutex_acquire(app.mutex, FuriWaitForever);
        memcpy(app.uid, uid, 7);
        app.number = number;
        if(uid[5] != 0x41 || uid[6] != 0x89) {
            app.state = StateNotDisc;
        } else if(lookup_song(&app, number, &a, &t, &r)) {
            app.state = StateSong;
        } else {
            app.state = StateUnknownSong;
        }
        furi_mutex_release(app.mutex);

        notification_message(
            notifications, app.state == StateSong ? &sequence_success : &sequence_error);
        view_port_update(view_port);
    }

    nfc_free(nfc);
    furi_record_close(RECORD_NOTIFICATION);
    gui_remove_view_port(gui, view_port);
    view_port_free(view_port);
    furi_record_close(RECORD_GUI);
    furi_message_queue_free(queue);
    furi_mutex_free(app.mutex);
    if(app.custom_entries) free(app.custom_entries);
    return 0;
}
