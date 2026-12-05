package com.vow.app.ui.screens.profile

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.data.model.User
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes
import coil.compose.AsyncImage

@Composable
fun EditProfileScreen(
    onSave: () -> Unit
) {
    val user = remember { getMockUser() }
    var name by remember { mutableStateOf(user.name) }
    var bio by remember { mutableStateOf(user.bio ?: "") }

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
            TextButton(onClick = { /* navigate back */ }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(androidx.compose.material.icons.Icons.Default.ArrowBack, "Back", tint = VowColors.OnBackground, modifier = Modifier.size(24.dp))
                    Text("Edit Profile", fontSize = 20.sp, color = VowColors.OnBackground)
                }
            }
            androidx.compose.foundation.layout.Spacer(modifier = Modifier.weight(1f))
            TextButton(onClick = onSave) {
                Text("Save", fontSize = 16.sp, color = VowColors.Primary, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item {
                // Photos
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp)
                    ) {
                        Text("Photos", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                        androidx.compose.foundation.lazy.LazyRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(user.photos.count() + 1) { index ->
                                if (index < user.photos.count()) {
                                    Box(modifier = Modifier.size(100.dp)) {
                                        AsyncImage(
                                            model = user.photos[index].url,
                                            contentDescription = "Photo",
                                            modifier = Modifier
                                                .fillMaxSize()
                                                .clip(VowShapes.medium),
                                            contentScale = androidx.compose.foundation.layout.ContentScale.Crop
                                        )
                                        if (user.photos[index].isMain) {
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxSize()
                                                    .background(VowColors.Scrim)
                                                    .clip(VowShapes.medium)
                                            ) {
                                                androidx.compose.foundation.layout.Box(
                                                    modifier = Modifier.align(Alignment.Center)
                                                ) {
                                                    Text("MAIN", fontSize = 10.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnPrimary)
                                                }
                                            }
                                        }
                                    }
                                } else if (user.photos.count() < 6) {
                                    Box(
                                        modifier = Modifier
                                            .size(100.dp)
                                            .background(VowColors.SurfaceVariant)
                                            .clip(VowShapes.medium),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Column(
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.Center
                                        ) {
                                            Icon(androidx.compose.material.icons.Icons.Default.Add, "", tint = VowColors.OnSurfaceMuted, modifier = Modifier.size(28.dp))
                                            Text("Add", fontSize = 12.sp, color = VowColors.OnSurfaceMuted)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            item {
                // Name
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp)
                    ) {
                        Text("Name", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                        TextField(
                            value = name,
                            onValueChange = { name = it },
                            label = { Text("Name") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                            colors = TextFieldDefaults.textFieldColors(
                                containerColor = VowColors.SurfaceVariant,
                                focusedContainerColor = VowColors.SurfaceVariant
                            )
                        )
                    }
                }
            }

            item {
                // Bio
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp)
                    ) {
                        Text("About Me", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                        TextField(
                            value = bio,
                            onValueChange = { bio = it },
                            label = { Text("Tell us about yourself") },
                            maxLines = 5,
                            modifier = Modifier.fillMaxWidth(),
                            colors = TextFieldDefaults.textFieldColors(
                                containerColor = VowColors.SurfaceVariant,
                                focusedContainerColor = VowColors.SurfaceVariant
                            )
                        )
                        Text("${bio.length}/500", fontSize = 12.sp, color = VowColors.OnSurfaceMuted, modifier = Modifier.align(Alignment.End))
                    }
                }
            }

            item {
                // Interests (simplified)
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = VowShapes.medium,
                    colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface)
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp)
                    ) {
                        Text("Interests", fontSize = 18.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                        Text("Tap to edit interests", fontSize = 14.sp, color = VowColors.OnSurfaceVariant)
                    }
                }
            }
        }
    }
}

fun getMockUser(): User {
    return com.vow.app.data.model.User(
        id = "current_user",
        email = "user@example.com",
        name = "Alex",
        gender = com.vow.app.data.model.Gender.MALE,
        birthDate = "1994-03-10",
        lookingFor = com.vow.app.data.model.LookingFor.WOMEN,
        bio = "Love hiking, photography, and trying new restaurants. Looking for someone to share adventures with!",
        photos = listOf(
            com.vow.app.data.model.Photo("1", "https://picsum.photos/seed/alex1/400/600", null, true, false, "approved", 0)
        ),
        interests = listOf("Travel", "Photography", "Hiking", "Cooking"),
        values = listOf("Honesty", "Adventure", "Kindness"),
        familyGoals = com.vow.app.data.model.FamilyGoals.MARRIAGE,
        wantChildren = com.vow.app.data.model.WantChildren.MAYBE,
        relationshipType = com.vow.app.data.model.RelationshipType.SERIOUS,
        location = com.vow.app.data.model.Location(40.7128, -74.0060, "New York", "USA"),
        distanceKm = null,
        isVerified = true,
        isPremium = false,
        isOnline = true,
        lastActive = null,
        matchPercentage = null,
        createdAt = "2024-01-01T10:00:00Z",
        updatedAt = "2024-01-01T10:00:00Z"
    )
}