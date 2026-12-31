// GTK 3 backend for the widget primitives declared in window.blood.
// No Memphis commands, presentation strings, credentials or application state.
#include <gtk/gtk.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static GtkWidget *widgets[128];
static GtkAccelGroup *shortcuts;
static GQueue events = G_QUEUE_INIT;
static char *message;
static bool closed, updating;
static GtkWidget *get(uint32_t id) {
    g_assert(id < G_N_ELEMENTS(widgets) && widgets[id]);
    return widgets[id];
}
static void enqueue(GtkWidget *widget, gpointer id) {
    if (!updating) g_queue_push_tail(&events, id);
}
static void stop(GtkWidget *widget, gpointer user) { closed = true; }

static gboolean receive(GIOChannel *channel, GIOCondition condition, gpointer data) {
    if (message) return G_SOURCE_CONTINUE;
    GIOStatus status = g_io_channel_read_line(channel, &message, NULL, NULL, NULL);
    if (status == G_IO_STATUS_NORMAL) {
        g_queue_push_tail(&events, GUINT_TO_POINTER(255));
        return G_SOURCE_CONTINUE;
    }
    if (status == G_IO_STATUS_AGAIN && !(condition & (G_IO_HUP | G_IO_ERR)))
        return G_SOURCE_CONTINUE;
    closed = true;
    return G_SOURCE_REMOVE;
}

bool desk_open(const char *title, size_t n, const char *css, size_t css_size) {
    if (!gtk_init_check(NULL, NULL)) return false;
    GtkCssProvider *theme = gtk_css_provider_new();
    GError *error = NULL;
    if (!gtk_css_provider_load_from_data(theme, css, css_size, &error)) {
        g_printerr("GTK CSS: %s\n", error->message);
        g_error_free(error);
        return false;
    }
    gtk_style_context_add_provider_for_screen(gdk_screen_get_default(), GTK_STYLE_PROVIDER(theme),
                                               GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
    g_object_unref(theme);
    GtkWidget *win = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    char *text = g_strndup(title, n);
    gtk_window_set_title(GTK_WINDOW(win), text);
    g_free(text);
    gtk_window_set_default_size(GTK_WINDOW(win), 1140, 750);
    gtk_widget_set_size_request(win, 740, 560);
    gtk_window_set_position(GTK_WINDOW(win), GTK_WIN_POS_CENTER);
    g_signal_connect(win, "destroy", G_CALLBACK(stop), NULL);
    widgets[1] = win;
    shortcuts = gtk_accel_group_new();
    gtk_window_add_accel_group(GTK_WINDOW(win), shortcuts);
    g_object_unref(shortcuts);
    GIOChannel *in = g_io_channel_unix_new(STDIN_FILENO);
    g_io_channel_set_flags(in, G_IO_FLAG_NONBLOCK, NULL);
    g_io_add_watch(in, G_IO_IN | G_IO_HUP | G_IO_ERR, receive, NULL);
    g_io_channel_unref(in);
    return true;
}

static void scroll_end(GtkAdjustment *adj, gpointer unused) {
    gtk_adjustment_set_value(adj, gtk_adjustment_get_upper(adj) - gtk_adjustment_get_page_size(adj));
}

void desk_add(uint32_t id, uint32_t parent, uint32_t kind, const char *s, size_t len,
              const char *style, size_t size, bool expand, int32_t gap) {
    GtkWidget *w, *box = get(parent);
    g_assert(id < G_N_ELEMENTS(widgets) && (!id || !widgets[id]));
    char *title = g_strndup(s, len);
    switch (kind) {
    case 1: case 2:
        w = gtk_box_new(kind == 1 ? GTK_ORIENTATION_VERTICAL : GTK_ORIENTATION_HORIZONTAL, gap);
        break;
    case 3:
        w = gtk_label_new(title);
        gtk_label_set_xalign(GTK_LABEL(w), size == 4 && !memcmp(style, "hero", 4) ? .5 : 0);
        if (!id) {
            gtk_label_set_line_wrap(GTK_LABEL(w), TRUE);
            gtk_label_set_line_wrap_mode(GTK_LABEL(w), PANGO_WRAP_WORD_CHAR);
            gtk_label_set_selectable(GTK_LABEL(w), TRUE);
            gtk_label_set_max_width_chars(GTK_LABEL(w), 1);
        } else {
            gtk_label_set_ellipsize(GTK_LABEL(w), PANGO_ELLIPSIZE_END);
        }
        break;
    case 4:
        w = gtk_button_new_with_label(title);
        gtk_widget_set_halign(gtk_bin_get_child(GTK_BIN(w)), GTK_ALIGN_START);
        g_signal_connect(w, "clicked", G_CALLBACK(enqueue), GUINT_TO_POINTER(id));
        break;
    case 5:
        w = gtk_entry_new();
        gtk_entry_set_placeholder_text(GTK_ENTRY(w), title);
        gtk_entry_set_max_length(GTK_ENTRY(w), gap);
        g_signal_connect(w, "activate", G_CALLBACK(enqueue), GUINT_TO_POINTER(id));
        break;
    case 6: {
        w = gtk_combo_box_text_new();
        GList *cells = gtk_cell_layout_get_cells(GTK_CELL_LAYOUT(w));
        g_object_set(cells->data,
                     "ellipsize", PANGO_ELLIPSIZE_END, "width-chars", gap, "max-width-chars", gap, NULL);
        g_list_free(cells);
        g_signal_connect(w, "changed", G_CALLBACK(enqueue), GUINT_TO_POINTER(id));
        break;
    }
    case 7:
        w = gtk_scrolled_window_new(NULL, NULL);
        gtk_scrolled_window_set_policy(GTK_SCROLLED_WINDOW(w), GTK_POLICY_NEVER, GTK_POLICY_AUTOMATIC);
        if (gap) g_signal_connect(gtk_scrolled_window_get_vadjustment(GTK_SCROLLED_WINDOW(w)),
                                  "changed", G_CALLBACK(scroll_end), NULL);
        break;
    case 8: {
        // Only static artwork from the layout. Never parse markup from a reply.
        w = gtk_image_new();
        GdkPixbufLoader *loader = gdk_pixbuf_loader_new_with_type("svg", NULL);
        if (loader) {
            gboolean loaded = gdk_pixbuf_loader_write(loader, (const guchar *)title, len, NULL);
            if (gdk_pixbuf_loader_close(loader, NULL) && loaded)
                gtk_image_set_from_pixbuf(GTK_IMAGE(w), gdk_pixbuf_loader_get_pixbuf(loader));
            g_object_unref(loader);
        }
        break;
    }
    default: g_error("Invalid widget kind");
    }
    g_free(title);
    if (id) widgets[id] = w;
    char *name = g_strndup(style, size);
    gtk_widget_set_name(w, name);
    g_free(name);
    if (gtk_widget_get_name(w) && !strcmp(gtk_widget_get_name(w), "center"))
        gtk_widget_set_halign(w, GTK_ALIGN_CENTER);
    if (GTK_IS_BOX(box)) gtk_box_pack_start(GTK_BOX(box), w, expand, TRUE, 0);
    else gtk_container_add(GTK_CONTAINER(box), w);
    gtk_widget_show(w);
}

void desk_shortcut(uint32_t id, const char *s, size_t n) {
    char *key = g_strndup(s, n);
    guint sym = 0;
    GdkModifierType modifiers;
    gtk_accelerator_parse(key, &sym, &modifiers);
    gtk_widget_add_accelerator(get(id), "clicked", shortcuts, sym, modifiers, GTK_ACCEL_VISIBLE);
    g_free(key);
}

void desk_icon(uint32_t id, const char *s, size_t n) {
    char *name = g_strndup(s, n);
    GtkWidget *image = gtk_image_new_from_icon_name(name, GTK_ICON_SIZE_BUTTON);
    gtk_widget_set_margin_end(image, 8);
    gtk_button_set_image(GTK_BUTTON(get(id)), image);
    gtk_button_set_always_show_image(GTK_BUTTON(get(id)), TRUE);
    gtk_widget_set_halign(gtk_bin_get_child(GTK_BIN(get(id))), GTK_ALIGN_START);
    g_free(name);
}

void desk_text(uint32_t id, const char *s, size_t n) {
    GtkWidget *w = get(id);
    char *text = g_strndup(s, n);
    if (GTK_IS_ENTRY(w)) {
        gtk_entry_set_text(GTK_ENTRY(w), text);
        gtk_editable_set_position(GTK_EDITABLE(w), -1);
    }
    else if (GTK_IS_LABEL(w)) gtk_label_set_text(GTK_LABEL(w), text);
    else if (GTK_IS_BUTTON(w)) gtk_button_set_label(GTK_BUTTON(w), text);
    else gtk_combo_box_text_append_text(GTK_COMBO_BOX_TEXT(w), text);
    g_free(text);
}

void desk_reset(uint32_t id) {
    GtkWidget *w = get(id);
    updating = true;
    if (GTK_IS_COMBO_BOX_TEXT(w)) gtk_combo_box_text_remove_all(GTK_COMBO_BOX_TEXT(w));
    else {
        GList *children = gtk_container_get_children(GTK_CONTAINER(w));
        for (GList *row = children; row; row = row->next) gtk_widget_destroy(row->data);
        g_list_free(children);
    }
    updating = false;
}

void desk_visible(uint32_t id, bool visible) { gtk_widget_set_visible(get(id), visible); }
void desk_enabled(uint32_t id, bool enabled) { gtk_widget_set_sensitive(get(id), enabled); }
void desk_focus(uint32_t id) { gtk_widget_grab_focus(get(id)); }
void desk_active(uint32_t id, bool active) {
    GtkStyleContext *style = gtk_widget_get_style_context(get(id));
    if (active) gtk_style_context_add_class(style, "active");
    else gtk_style_context_remove_class(style, "active");
}
void desk_choose(uint32_t id, uint32_t index) {
    updating = true;
    gtk_combo_box_set_active(GTK_COMBO_BOX(get(id)), index);
    updating = false;
}
uint32_t desk_index(uint32_t id) {
    return MAX(0, gtk_combo_box_get_active(GTK_COMBO_BOX(get(id))));
}
uint32_t desk_next(void) {
    while (!closed && g_queue_is_empty(&events)) gtk_main_iteration_do(TRUE);
    return closed ? 0 : GPOINTER_TO_UINT(g_queue_pop_head(&events));
}
uint64_t desk_read(uint32_t id, unsigned char *dst, size_t capacity) {
    const char *s = id == 255 ? message : gtk_entry_get_text(GTK_ENTRY(get(id)));
    size_t n = s ? strlen(s) : 0;
    if (n > capacity) n = 0;
    if (n) memcpy(dst, s, n);
    if (id == 255) g_clear_pointer(&message, g_free);
    return n;
}
void desk_write(const unsigned char *s, size_t count) {
    if (fwrite(s, 1, count, stdout) != count || fputc('\n', stdout) < 0 || fflush(stdout)) closed = true;
}
