package com.vow.app.ui.screens.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes

@Composable
fun SettingsScreen(
    onNotificationSettings: () -> Unit,
    onPrivacySettings: () -> Unit,
    onBlockedUsers: () -> Unit,
    onHelp: () -> Unit,
    onTerms: () -> Unit,
    onPrivacyPolicy: () -> Unit,
    onCommunityGuidelines: () -> Unit,
    onDeleteAccount: () -> Unit,
    onAbout: () -> Unit,
    onLogout: () -> Unit
) {
    var pushEnabled by remember { mutableStateOf(true) }
    var emailEnabled by remember { mutableStateOf(true) }
    var matchNotifications by remember { mutableStateOf(true) }
    var messageNotifications by remember { mutableStateOf(true) }
    var likeNotifications by remember { mutableStateOf(true) }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Top
    ) {
        // Top bar
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            androidx.compose.material3.IconButton(onClick = { /* navigate back */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.ArrowBack, "Back", tint = VowColors.OnBackground, modifier = Modifier.size(24.dp))
            }
            Text("Settings", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
        }

        androidx.compose.foundation.lazy.LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item {
                // Account section
                SettingsSection("Account") {
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Person,
                        title = "Edit Profile",
                        onClick = { /* navigate to edit profile */ }
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Shield,
                        title = "Identity Verification",
                        subtitle = "Get verified to increase trust",
                        onClick = { /* navigate to verification */ }
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Star,
                        title = "Premium",
                        subtitle = "Unlock unlimited likes and more",
                        onClick = { /* navigate to premium */ }
                    )
                }
            }

            item {
                // Notifications section
                SettingsSection("Notifications") {
                    SettingsSwitchItem(
                        icon = androidx.compose.material.icons.Icons.Default.Notifications,
                        title = "Push Notifications",
                        subtitle = "Receive notifications on your device",
                        checked = pushEnabled,
                        onCheckedChange = { pushEnabled = it }
                    )
                    SettingsSwitchItem(
                        icon = androidx.compose.material.icons.Icons.Default.Email,
                        title = "Email Notifications",
                        subtitle = "Receive updates via email",
                        checked = emailEnabled,
                        onCheckedChange = { emailEnabled = it }
                    )
                    SettingsSwitchItem(
                        icon = androidx.compose.material.icons.Icons.Default.Favorite,
                        title = "New Matches",
                        subtitle = "Get notified when you have a new match",
                        checked = matchNotifications,
                        onCheckedChange = { matchNotifications = it }
                    )
                    SettingsSwitchItem(
                        icon = androidx.compose.material.icons.Icons.Default.Chat,
                        title = "New Messages",
                        subtitle = "Get notified when you receive a message",
                        checked = messageNotifications,
                        onCheckedChange = { messageNotifications = it }
                    )
                    SettingsSwitchItem(
                        icon = androidx.compose.material.icons.Icons.Default.Notifications,
                        title = "New Likes",
                        subtitle = "Get notified when someone likes you",
                        checked = likeNotifications,
                        onCheckedChange = { likeNotifications = it }
                    )
                }
            }

            item {
                // Preferences section
                SettingsSection("Preferences") {
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Tune,
                        title = "Discovery Preferences",
                        subtitle = "Age range, distance, gender",
                        onClick = { /* navigate to preferences */ }
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Language,
                        title = "Language",
                        subtitle = "English",
                        onClick = { /* navigate to language */ }
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.DarkMode,
                        title = "Theme",
                        subtitle = "System default",
                        onClick = { /* navigate to theme */ }
                    )
                }
            }

            item {
                // Privacy & Safety section
                SettingsSection("Privacy & Safety") {
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.PrivacyTip,
                        title = "Privacy Settings",
                        subtitle = "Control who can see your profile",
                        onClick = onPrivacySettings
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Block,
                        title = "Blocked Users",
                        subtitle = "Manage your blocked users",
                        onClick = onBlockedUsers
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Report,
                        title = "Report a User",
                        subtitle = "Help keep Vow safe",
                        onClick = { /* navigate to report */ }
                    )
                }
            }

            item {
                // Support section
                SettingsSection("Support") {
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Help,
                        title = "Help Center",
                        subtitle = "FAQs and guides",
                        onClick = onHelp
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Description,
                        title = "Terms of Service",
                        subtitle = "Read our terms",
                        onClick = onTerms
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.PrivacyTip,
                        title = "Privacy Policy",
                        subtitle = "How we handle your data",
                        onClick = onPrivacyPolicy
                    )
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Groups,
                        title = "Community Guidelines",
                        subtitle = "Our community standards",
                        onClick = onCommunityGuidelines
                    )
                }
            }

            item {
                // About section
                SettingsSection("About") {
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.Info,
                        title = "About Vow",
                        subtitle = "Version 1.0.0",
                        onClick = onAbout
                    )
                }
            }

            item {
                // Danger zone
                SettingsSection("Danger Zone") {
                    SettingsItem(
                        icon = androidx.compose.material.icons.Icons.Default.DeleteForever,
                        title = "Delete Account",
                        subtitle = "Permanently delete your account and all data",
                        titleColor = VowColors.ErrorRed,
                        onClick = onDeleteAccount
                    )
                }
            }

            item {
                // Logout
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    TextButton(
                        onClick = onLogout,
                        modifier = Modifier.fillMaxWidth().padding(16.dp)
                    ) {
                        Row(
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(androidx.compose.material.icons.Icons.Default.Logout, "", tint = VowColors.ErrorRed, modifier = Modifier.size(20.dp).padding(end = 12.dp))
                            Text("Log Out", fontSize = 16.sp, color = VowColors.ErrorRed, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun SettingsSection(
    title: String,
    content: @Composable () -> Unit
) {
    Column(verticalArrangement = Arrangement.spacedBy(0.dp)) {
        Text(
            text = title,
            fontSize = 14.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
            color = VowColors.OnSurfaceVariant,
            modifier = Modifier.padding(vertical = 8.dp)
        )
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = VowShapes.medium,
            colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(0.dp)) {
                content()
            }
        }
    }
}

@Composable
fun SettingsItem(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String? = null,
    titleColor: androidx.compose.ui.graphics.Color = VowColors.OnBackground,
    onClick: () -> Unit
) {
    androidx.compose.material3.TextButton(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().padding(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Icon(icon, "", tint = VowColors.OnSurfaceVariant, modifier = Modifier.size(24.dp))
                Column(
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Text(title, fontSize = 16.sp, color = titleColor)
                    subtitle?.let {
                        Text(it, fontSize = 12.sp, color = VowColors.OnSurfaceVariant)
                    }
                }
            }
            Icon(androidx.compose.material.icons.Icons.Default.ChevronRight, "", tint = VowColors.OnSurfaceMuted, modifier = Modifier.size(24.dp))
        }
    }
}

@Composable
fun SettingsSwitchItem(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String? = null,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    androidx.compose.material3.TextButton(
        onClick = { onCheckedChange(!checked) },
        modifier = Modifier.fillMaxWidth().padding(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Icon(icon, "", tint = VowColors.OnSurfaceVariant, modifier = Modifier.size(24.dp))
                Column(
                    verticalArrangement = Arrangement.spacedBy(2.dp)
                ) {
                    Text(title, fontSize = 16.sp, color = VowColors.OnBackground)
                    subtitle?.let {
                        Text(it, fontSize = 12.sp, color = VowColors.OnSurfaceVariant)
                    }
                }
            )
            Switch(
                checked = checked,
                onCheckedChange = onCheckedChange,
                colors = androidx.compose.material3.SwitchDefaults.colors(
                    checkedThumbColor = VowColors.Primary,
                    checkedTrackColor = VowColors.Primary.copy(alpha = 0.3f),
                    uncheckedThumbColor = VowColors.OnSurfaceMuted,
                    uncheckedTrackColor = VowColors.OnSurfaceMuted.copy(alpha = 0.3f)
                )
            )
        }
    }
}